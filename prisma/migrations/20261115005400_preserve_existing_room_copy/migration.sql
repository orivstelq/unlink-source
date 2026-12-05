BEGIN;
-- Preserve the original Room definitions; field grouping supplies the new context.
UPDATE community.rooms SET description='Building, learning, and engineering'
 WHERE id='00000000-0000-4000-8000-000000000003'
 AND slug='dev-room' AND description='Software, computing and digital systems';
COMMIT;
