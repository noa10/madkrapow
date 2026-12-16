"""Loopback-only synthetic user, QR table, menu, and status data. No writes."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

time = "2026-12-16T00:00:00.000Z"
def ident(n): return f"00000000-0000-4000-8000-{n:012d}"
category_id = ident(1)
def item(n, name, description, cents, spice=1, signature=False):
    return dict(id=ident(n), category_id=category_id, name=name,
                slug=name.lower().replace(" ", "-"), description=description,
                price_cents=cents, image_url="/hero-wok-kra-pao.jpg",
                is_available=True, sort_order=n, spice_level=spice,
                ingredients=["Thai basil", "chili"], is_signature=signature,
                created_at=time, updated_at=time, archived_at=None,
                menu_item_modifier_groups=[])
items = [
    item(2, "Chicken Pad Kra Pao", "Wok-seared chicken with fragrant Thai basil and chili over rice.", 1590, 2, True),
    item(3, "Beef Pad Kra Pao", "Savoury stir-fried beef, basil and chili over jasmine rice.", 1790, 3),
    item(4, "Tofu Pad Kra Pao", "Golden tofu, Thai basil and a gentle chili kick.", 1390, 1),
]
category = dict(id=category_id, name="Kra Pao Rice", description="Wok-fired Thai basil favourites", sort_order=1,
                is_active=True, created_at=time, updated_at=time, archived_at=None, menu_items=items)
sides_id = ident(20)
sides = []
for number, name in enumerate((
    "Lime cabbage", "Garlic greens", "Jasmine rice", "Basil cucumber", "Crisp shallots",
    "Coconut rice", "Chilli relish", "Pickled vegetables", "Ginger greens", "Roasted pumpkin",
    "Lemongrass mushrooms", "Sweet corn", "Sesame greens", "Crispy tofu", "Tamarind vegetables",
), 21):
    row = item(number, name, "Example menu item for the local appearance suite.", 650 + number * 10, 0)
    sides.append({**row, "category_id": sides_id, "image_url": None})
side_category = dict(id=sides_id, name="Sides", description="Example side dishes", sort_order=2,
                     is_active=True, created_at=time, updated_at=time, archived_at=None, menu_items=sides)
categories = [category, side_category]
settings = dict(id=ident(10), store_name="Mad Krapow", address=None, phone=None, operating_hours={d: {"open":"00:00","close":"23:59"} for d in ("mon","tue","wed","thu","fri","sat","sun")},
                kitchen_lead_minutes=20, cutlery_enabled=True, cutlery_default=True, lalamove_market=None, min_order_amount=0, delivery_fee=0, logo_url=None,
                hero_image_url=None, delivery_enabled=True, pickup_enabled=True)
branding = dict(id=ident(11), notice_enabled=False, notice_text=None, notice_bg_color=None, notice_text_color=None,
                logo_url=None, hero_image_url=None)
table = dict(id=ident(71), label="Preview Table 7", zone="Preview", seats=4, is_active=True)
fixture_user = dict(id=ident(80), aud="authenticated", role="authenticated", email="appearance-preview@example.invalid",
                    email_confirmed_at=time, confirmed_at=time, app_metadata={}, user_metadata={},
                    created_at=time, updated_at=time)
fixtures = {
    ident(100): ("preparing","MK-PREVIEW"),
    ident(101): ("cancelled","MK-CANCEL"),
    ident(102): ("pending","MK-PENDING"),
}
def synthetic_order(order_id):
    status, code = fixtures[order_id]
    return dict(id=order_id, order_number=code, display_code=code, status=status,
                source="web", delivery_type="self_pickup", fulfillment_type="asap",
                payment_method="stripe", subtotal_cents=1590, total_cents=1590,
                delivery_fee_cents=0, discount_cents=0, created_at=time,
                updated_at=time, customer_id=fixture_user["id"], table_id=table["id"], pax=2,
                table_label=table["label"], order_items=[dict(menu_item_name=items[0]["name"], quantity=1,
                    line_total_cents=1590, notes=None, order_item_modifiers=[])],
                payments=[dict(method="stripe", status="succeeded", paid_at=time, raw={})] if status=="preparing" else [])
class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return
    def reply(self, status, value=None, *, head=False):
        body=b"" if value is None else json.dumps(value,separators=(",",":")).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(body)))
        self.send_header("Access-Control-Allow-Origin","http://127.0.0.1:4880")
        self.send_header("Access-Control-Allow-Methods","GET,HEAD,OPTIONS,POST")
        self.send_header("Access-Control-Allow-Headers","apikey,authorization,x-client-info,content-type,accept,prefer")
        self.end_headers()
        if not head and body:
            self.wfile.write(body)
    def do_OPTIONS(self): self.reply(204)
    def do_HEAD(self): self.route(head=True)
    def do_GET(self): self.route()
    def do_POST(self):
        if urlparse(self.path).path.startswith("/rest/v1/rpc/"):
            if int(self.headers.get("Content-Length","0")) > 0:
                self.rfile.read(int(self.headers["Content-Length"]))
            self.reply(200, [])
        else: self.reply(405, {"message":"Fixture does not write data"})
    def route(self, *,head=False):
        p=urlparse(self.path).path
        if p=="/fixture-health":
            return self.reply(200,{"synthetic":True,"categories":len(categories),"items":len(items)+len(sides)},head=head)
        bearer = self.headers.get("Authorization", "")
        if p == "/auth/v1/user" and bearer.endswith(".appearancefixture"):
            return self.reply(200, fixture_user, head=head)
        if p == "/auth/v1/user" and bearer.endswith(".appearanceunverifiedfixture"):
            return self.reply(200, {**fixture_user, "email_confirmed_at":None, "confirmed_at":None}, head=head)
        if p.startswith("/auth/"):
            return self.reply(401,{"message":"Anonymous fixture; no account"},head=head)
        if p=="/rest/v1/categories": data=categories
        elif p=="/rest/v1/menu_items":
            q=parse_qs(urlparse(self.path).query)
            data=[{**row,"category":{"id":c["id"],"name":c["name"]}} for c in categories for row in c["menu_items"]]
            for key in ("slug", "id"):
                if key in q and q[key][0].startswith("eq."):
                    data=[row for row in data if row[key]==q[key][0][3:]]
            if "application/vnd.pgrst.object+json" in self.headers.get("Accept",""):
                if len(data)!=1: return self.reply(406,{"code":"PGRST116","message":"Not exactly one synthetic menu row"},head=head)
                data=data[0]
        elif p=="/rest/v1/restaurant_tables":
            query=parse_qs(urlparse(self.path).query)
            matches=query.get("qr_token")==["eq.demo-appearance-table-token"]
            data=table if matches else None
        elif p=="/rest/v1/orders":
            query=parse_qs(urlparse(self.path).query)
            exact=query.get("id", [""])[0].removeprefix("eq.")
            if exact not in fixtures: return self.reply(406,{"code":"PGRST116","message":"No fixture order"},head=head)
            data=synthetic_order(exact)
        elif p=="/rest/v1/store_settings": data=settings
        elif p=="/rest/v1/store_branding":
            data=[branding] if "application/vnd.pgrst.object+json" not in self.headers.get("Accept","") else branding
        elif p.startswith("/rest/v1/"): data=[]
        else: return self.reply(404,{"message":"Fixture only"},head=head)
        return self.reply(200,data,head=head)
if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 4881), Handler).serve_forever()
