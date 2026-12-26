-- Named areas used by "near ..." search: forest and park boundaries.
CREATE TABLE IF NOT EXISTS places (
    id    SERIAL PRIMARY KEY,
    name  TEXT NOT NULL,
    kind  TEXT NOT NULL CHECK (kind IN ('national_forest', 'national_park')),
    geom  geometry(Geometry, 4326) NOT NULL,
    UNIQUE (kind, name)
);
