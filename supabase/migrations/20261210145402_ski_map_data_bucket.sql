insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'ski-map-data',
  'ski-map-data',
  true,
  45000000,
  array['application/octet-stream', 'application/json']::text[]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;