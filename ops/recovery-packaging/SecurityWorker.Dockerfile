ARG PG_IMAGE
ARG NODE_IMAGE
ARG DEBIAN_IMAGE
FROM ${PG_IMAGE} AS pin-builder
RUN apt-get update && apt-get install -y --no-install-recommends --allow-downgrades libpq5=18.7-1.pgdg13+2 gcc=4:14.2.0-1 libc6-dev=2.41-12+deb13u5 libssl-dev=3.5.9-1~deb13u1 patchelf=0.18.0-1.4 && rm -rf /var/lib/apt/lists/*
COPY libpq-peer-pin.c /build/libpq-peer-pin.c
# Exact approved ABI at compile time; no environment or runtime opt-out.
RUN cc -std=c11 -O2 -Wall -Wextra -Werror -DUNLINK_OPENSSL_VERSION=0x30500090UL -fPIC -shared -Wl,-z,relro,-z,now,-Bsymbolic-functions -o /build/libpq-peer-pin.so /build/libpq-peer-pin.c -lssl -lcrypto -ldl -pthread && \
    dpkg-query -W > /build/build-packages.txt && sha256sum /build/libpq-peer-pin.so > /build/peer-pin.sha256
FROM pin-builder AS tools
RUN mkdir -p /export/bin /export/lib && \
    cp /usr/lib/postgresql/17/bin/pg_dump /usr/lib/postgresql/17/bin/pg_restore /usr/lib/postgresql/17/bin/psql /export/bin/ && \
    ldd /export/bin/* | awk '/=> \// && $1 !~ /^(libc\.so|libm\.so|libpthread\.so|libdl\.so|librt\.so|libresolv\.so)/ {print $3}' | sort -u | xargs -r -I '{}' cp -L '{}' /export/lib/ && \
    for tool in pg_dump pg_restore psql; do \
      patchelf --add-needed /opt/unlink/libpq-peer-pin.so /export/bin/$tool; \
      patchelf --print-needed /export/bin/$tool | grep -Fx /opt/unlink/libpq-peer-pin.so; \
    done && sha256sum /export/bin/* > /export/native-clients.sha256
FROM ${NODE_IMAGE} AS node-runtime
# Only the runtime executable is needed: no npm, yarn or their dependency trees.
FROM ${DEBIAN_IMAGE}
# Install the native library closure through signed APT metadata. Copying .so
# files without package ownership hid Debian backports from the previous SBOM.
COPY --from=tools /etc/apt/sources.list.d/pgdg.list /etc/apt/sources.list.d/pgdg.list
COPY --from=tools /usr/local/share/keyrings/postgres.gpg.asc /usr/local/share/keyrings/postgres.gpg.asc
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libreadline8t64 libpq5=18.7-1.pgdg13+2 libssl3t64=3.5.9-1~deb13u1 && rm -rf /var/lib/apt/lists/* && \
    mkdir -p /work /artifacts /usr/lib/ssl /opt/pg/lib && chmod 0755 /usr/lib/ssl && chmod 0700 /work /artifacts && chown 10001:10001 /work /artifacts && \
    dpkg-query -W > /usr/local/share/unlink-runtime-packages.txt
WORKDIR /opt/unlink
COPY --from=node-runtime --chmod=0555 /usr/local/bin/node /usr/local/bin/node
COPY --from=tools /export/bin/ /opt/pg/bin/
COPY --from=tools /export/native-clients.sha256 /opt/pg/native-clients.sha256
COPY --from=tools --chmod=0444 /etc/ssl/openssl.cnf /usr/lib/ssl/openssl.cnf
COPY --from=pin-builder --chmod=0444 /build/libpq-peer-pin.so /build/peer-pin.sha256 /build/build-packages.txt /opt/unlink/
COPY --chmod=0444 worker.mjs /opt/unlink/worker.mjs
COPY --chmod=0555 check-native-linkage.sh /opt/unlink/check-native-linkage.sh
RUN /opt/unlink/check-native-linkage.sh > /usr/local/share/unlink-native-linkage.txt
ENV NODE_ENV=production LD_LIBRARY_PATH=/opt/pg/lib
USER 10001:10001
ENTRYPOINT ["node", "/opt/unlink/worker.mjs"]
CMD []
