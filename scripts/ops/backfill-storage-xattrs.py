#!/usr/bin/env python3
"""Backfill storage-api file-backend xattrs from storage.objects metadata.

Why: storage-api's file backend stores object content-type/cache-control as
filesystem extended attributes (`user.supabase.content-type`, ...). A migration
that copies only file bytes (rsync without -X, scp, docker cp, ...) drops them,
so every restored object is served as `application/octet-stream`. Next.js's
image optimizer rejects non-image content types with 400
INVALID_IMAGE_OPTIMIZE_REQUEST, which shows up as broken images on the site.

Run on the self-hosted Supabase host:

    sudo python3 backfill-storage-xattrs.py

It reads storage.objects via `docker exec supabase-db psql`, resolves each
object to its on-disk path, sets the xattrs, and bumps mtime so CDN caches
(which key revalidation on Last-Modified/ETag) refetch the corrected headers.
"""

import os
import subprocess
import sys

DB_CONTAINER = "supabase-db"
STORAGE_ROOT = "/home/ubuntu/supabase/docker/volumes/storage"
# storage-api file backend layout: <root>/<GLOBAL_S3_BUCKET>/<tenant>/<bucket>/<key>[/<version>]
GLOBAL_S3_BUCKET = "stub"
TENANT_ID = "stub"

QUERY = """
select bucket_id, name, version,
       metadata->>'mimetype',
       metadata->>'cacheControl',
       metadata->>'contentEncoding'
from storage.objects
order by bucket_id, name;
"""


def fetch_objects():
    out = subprocess.run(
        [
            "docker",
            "exec",
            DB_CONTAINER,
            "psql",
            "-U",
            "postgres",
            "-d",
            "postgres",
            "-Atc",
            QUERY,
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    rows = []
    for line in out.splitlines():
        if not line.strip():
            continue
        bucket, name, version, mimetype, cache_control, content_encoding = line.split("|")
        rows.append(
            {
                "bucket": bucket,
                "name": name,
                "version": version or None,
                "mimetype": mimetype or None,
                "cache_control": cache_control or None,
                "content_encoding": content_encoding or None,
            }
        )
    return rows


def object_path(obj):
    base = os.path.join(STORAGE_ROOT, GLOBAL_S3_BUCKET, TENANT_ID, obj["bucket"], obj["name"])
    if obj["version"]:
        candidate = os.path.join(base, obj["version"])
        if os.path.isfile(candidate):
            return candidate
    # Fall back to the newest regular file in the version directory.
    if os.path.isdir(base):
        files = [os.path.join(base, f) for f in os.listdir(base) if os.path.isfile(os.path.join(base, f))]
        files = [f for f in files if not f.endswith(".info")]
        if len(files) == 1:
            return files[0]
        if files:
            return max(files, key=os.path.getmtime)
    return None


def main():
    dry_run = "--dry-run" in sys.argv[1:]
    if not dry_run and os.geteuid() != 0:
        print("Run as root (sudo) so xattrs can be written on node-owned files.", file=sys.stderr)
        return 1

    failures = 0
    for obj in fetch_objects():
        path = object_path(obj)
        if path is None:
            failures += 1
            print(f"MISSING  {obj['bucket']}/{obj['name']} (version={obj['version']})")
            continue
        if dry_run:
            print(f"WOULD    {obj['bucket']}/{obj['name']} -> {path} [{obj['mimetype']}]")
            continue
        if obj["mimetype"]:
            os.setxattr(path, b"user.supabase.content-type", obj["mimetype"].encode())
        if obj["cache_control"]:
            os.setxattr(path, b"user.supabase.cache-control", obj["cache_control"].encode())
        if obj["content_encoding"]:
            os.setxattr(path, b"user.supabase.content-encoding", obj["content_encoding"].encode())
        # Bump mtime so CDN edge caches see a new Last-Modified and refetch.
        os.utime(path, None)
        attrs = {a: os.getxattr(path, a).decode() for a in os.listxattr(path)}
        print(f"OK       {obj['bucket']}/{obj['name']} {attrs}")

    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
