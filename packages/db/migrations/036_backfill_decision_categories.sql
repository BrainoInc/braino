-- Decisions now live in one collection and carry categories (braino#267,
-- braino#269), and a search for "category:Product" or "product decisions"
-- reads only those labels. A workspace made before that keeps its four logs
-- (Product, Design, Architectural and Security decisions), whose records have
-- no categories, so the search found none of them. Okiemute Izobo chose on
-- 2026-12-26 to backfill: each such decision takes the category of the
-- collection it sits in. Nothing moves and nothing is deleted. A decision that
-- already has categories keeps them. updated_at stays as it was, as in
-- 015_unretire_rewritten_logs: a fresh one would put every old decision in
-- this week's briefs.
UPDATE nodes n
   SET extra = jsonb_set(
         coalesce(n.extra, '{}'::jsonb),
         '{categories}',
         jsonb_build_array(
           CASE c.data->>'template_handle'
             WHEN 'product-decisions' THEN 'Product'
             WHEN 'design-decisions' THEN 'Design'
             WHEN 'architectural-decisions' THEN 'Architectural'
             WHEN 'security-decisions' THEN 'Security'
           END))
  FROM collections c
 WHERE c.id = n.collection_id
   AND n.node_type = 'decision'
   AND c.data->>'template_handle' IN (
         'product-decisions', 'design-decisions',
         'architectural-decisions', 'security-decisions')
   AND jsonb_typeof(n.extra->'categories') IS DISTINCT FROM 'array';
