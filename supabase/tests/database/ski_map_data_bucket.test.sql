begin;

select plan(14);

select is((select name from storage.buckets where id = 'ski-map-data'),
  'ski-map-data', 'ski map bucket exists under its public URL name');
select is((select public from storage.buckets where id = 'ski-map-data'),
  true, 'ski map bucket serves public URLs');
select is((select file_size_limit from storage.buckets where id = 'ski-map-data'),
  45000000::bigint, 'ski map objects are capped at 45,000,000 bytes');
select is((select allowed_mime_types from storage.buckets where id = 'ski-map-data'),
  array['application/octet-stream', 'application/json']::text[],
  'ski map bucket allows only archive and manifest MIME types');
select is((select public from storage.buckets where id = 'track-geometries'),
  false, 'track geometry remains private');
select is((select file_size_limit from storage.buckets where id = 'track-geometries'),
  8388608::bigint, 'track geometry keeps its 8 MiB limit');

insert into storage.objects (bucket_id, name, metadata)
values ('ski-map-data', 'runs/2026-12-10.1.pmtiles', '{"size": 127}'::jsonb);

-- Local SQL exercises the same DELETE policy as the Storage API, not the direct-delete guard.
set local storage.allow_delete_query = 'true';

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('ski-map-data', 'runs/2026-12-10.2.pmtiles')$$,
  '42501', null, 'anon cannot upload a ski archive');
select lives_ok(
  $$update storage.objects set metadata = '{}'::jsonb
    where bucket_id = 'ski-map-data' and name = 'runs/2026-12-10.1.pmtiles'$$,
  'anon update is filtered by RLS');
select lives_ok(
  $$delete from storage.objects where bucket_id = 'ski-map-data' and name = 'runs/2026-12-10.1.pmtiles'$$,
  'anon delete is filtered by RLS');
reset role;
reset request.jwt.claims;
select is((select metadata from storage.objects
  where bucket_id = 'ski-map-data' and name = 'runs/2026-12-10.1.pmtiles'),
  '{"size": 127}'::jsonb, 'anon cannot change or remove the published archive');

set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}';
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('ski-map-data', 'runs/2026-12-10.3.pmtiles')$$,
  '42501', null, 'authenticated role cannot upload a ski archive');
select lives_ok(
  $$update storage.objects set metadata = '{}'::jsonb
    where bucket_id = 'ski-map-data' and name = 'runs/2026-12-10.1.pmtiles'$$,
  'authenticated update is filtered by RLS');
select lives_ok(
  $$delete from storage.objects where bucket_id = 'ski-map-data' and name = 'runs/2026-12-10.1.pmtiles'$$,
  'authenticated delete is filtered by RLS');
reset role;
reset request.jwt.claims;
select is((select metadata from storage.objects
  where bucket_id = 'ski-map-data' and name = 'runs/2026-12-10.1.pmtiles'),
  '{"size": 127}'::jsonb, 'authenticated role cannot change or remove the published archive');

select * from finish();
rollback;
