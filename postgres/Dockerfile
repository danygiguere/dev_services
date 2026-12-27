# PostgreSQL with PostGIS, for databases that store places and areas. The other databases don't change.
ARG DB_IMAGE
FROM ${DB_IMAGE}
# Both together: PostGIS doesn't load in an older minor version of PostgreSQL than the one it was built for.
RUN apt-get update && apt-get install -y --no-install-recommends "postgresql-$PG_MAJOR" "postgresql-$PG_MAJOR-postgis-3" && rm -rf /var/lib/apt/lists/*
