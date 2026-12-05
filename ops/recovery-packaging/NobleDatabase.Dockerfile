ARG UBUNTU_IMAGE
ARG ENTRYPOINT_IMAGE
FROM ${ENTRYPOINT_IMAGE} AS entrypoint-source
FROM ${UBUNTU_IMAGE} AS repository-key
# Build-only inspection tooling; no private key is generated/imported.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates=20260816ubuntu0.24.04.2 gnupg=2.4.4-2ubuntu17.6
COPY --from=entrypoint-source /usr/local/share/keyrings/postgres.gpg.asc /keys/pgdg.asc
RUN gpg --batch --show-keys --with-colons /keys/pgdg.asc > /keys/pgdg.identity && \
    test "$(grep -c '^pub:' /keys/pgdg.identity)" = 1 && \
    grep -Fx 'fpr:::::::::B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8:' /keys/pgdg.identity && \
    gpg --batch --dearmor --output /keys/pgdg.gpg /keys/pgdg.asc && \
    gpg --batch --show-keys --with-colons /usr/share/keyrings/ubuntu-archive-keyring.gpg > /keys/ubuntu.identity && \
    grep -Fx 'fpr:::::::::F6ECB3762474EDA9D21B7022871920D1991BC93C:' /keys/ubuntu.identity
FROM ${UBUNTU_IMAGE} AS runtime-files
ARG TARGETARCH
COPY --from=repository-key /keys/pgdg.gpg /usr/share/keyrings/unlink-pgdg.gpg
COPY --from=repository-key /keys/pgdg.identity /keys/ubuntu.identity /usr/local/share/unlink-provenance/
COPY noble-${TARGETARCH}.packages.lock /tmp/runtime.packages.lock
RUN set -eu; \
    export DEBIAN_FRONTEND=noninteractive; \
    printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d; chmod 0755 /usr/sbin/policy-rc.d; \
    apt-get update; apt-get install -y --no-install-recommends ca-certificates=20260816ubuntu0.24.04.2; \
    printf 'deb [signed-by=/usr/share/keyrings/unlink-pgdg.gpg] https://apt.postgresql.org/pub/repos/apt noble-pgdg main 17\n' > /etc/apt/sources.list.d/unlink-pgdg.list; \
    apt-get -o Debug::Acquire::gpgv=true update; \
    apt-get install -y --no-install-recommends postgresql-common=297.pgdg24.04+1; \
    printf 'create_main_cluster = false\n' > /etc/postgresql-common/createcluster.conf; \
    if grep -Eqv '^[a-z0-9][a-z0-9+.:~-]*=[0-9][A-Za-z0-9+.:~_-]*$' /tmp/runtime.packages.lock; then exit 65; fi; \
    xargs -r apt-get install -y --no-install-recommends < /tmp/runtime.packages.lock; \
    localedef -i en_US -c -f UTF-8 -A /usr/share/locale/locale.alias en_US.UTF-8; \
    test ! -e /var/lib/postgresql/17/main/PG_VERSION; \
    if getent passwd 10001 || getent group 10001; then exit 65; fi; \
    printf 'unlink:x:10001:10001:Unlink isolated database:/nonexistent:/usr/sbin/nologin\n' >> /etc/passwd; \
    printf 'unlink:x:10001:\n' >> /etc/group; \
    dpkg-query -W -f='${binary:Package}=${Version}\n' | LC_ALL=C sort > /usr/local/share/unlink-runtime-packages.lock; \
    cmp /tmp/runtime.packages.lock /usr/local/share/unlink-runtime-packages.lock; \
    rm -f /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem; \
    test ! -e /etc/ssl/private/ssl-cert-snakeoil.key; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/*
COPY --from=entrypoint-source --chmod=0555 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN echo '48647812e68165e2943abe82a1a7cb8364d6e9f8b6b6aefc179868b66a327c46  /usr/local/bin/docker-entrypoint.sh' | sha256sum --check - && install -d -m 0555 /docker-entrypoint-initdb.d
# Publish only the cleaned root filesystem, never inherited key-bearing layers.
FROM scratch
COPY --from=runtime-files / /
COPY postgresql.conf pg_hba.conf /etc/unlink/
COPY --chmod=0555 database-entrypoint.sh /usr/local/bin/unlink-database
USER 10001:10001
ENV PGDATA=/var/lib/postgresql/data/pgdata PG_MAJOR=17 PG_VERSION=17.12-1.pgdg24.04+1 LANG=en_US.utf8
ENV PATH=/usr/lib/postgresql/17/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENTRYPOINT ["/usr/local/bin/unlink-database"]
CMD []
