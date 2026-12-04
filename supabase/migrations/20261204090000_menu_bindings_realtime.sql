-- The POS caches the whole sellable menu and refreshes it from realtime
-- events. Binding a modifier group to a dish (or editing a group) changes that
-- payload, but neither table was in the publication: 022 deliberately left
-- them out because the customer app refetches everything whenever one of the
-- three subscribed tables fires. The POS has no such trigger, so subscribe
-- these explicitly.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'modifier_groups'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.modifier_groups;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'menu_item_modifier_groups'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.menu_item_modifier_groups;
  END IF;
END $$;
