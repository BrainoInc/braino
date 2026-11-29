-- The migration runner re-seals every integration credential inside the same
-- transaction because authenticated encryption cannot be rewritten in SQL.
SELECT 1;
