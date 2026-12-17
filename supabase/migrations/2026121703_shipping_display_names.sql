alter table public.plan_driver_message_settings
  add column shipping_names jsonb not null default '{"BEST":"เบส","AUN":"อั๋น","FOLK":"โฟล๊ค"}'::jsonb
  check (jsonb_typeof(shipping_names) = 'object');

grant update (shipping_names) on public.plan_driver_message_settings to authenticated;
