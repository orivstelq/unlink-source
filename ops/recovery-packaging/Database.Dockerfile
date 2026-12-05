ARG PG_IMAGE
FROM ${PG_IMAGE}
COPY postgresql.conf pg_hba.conf /etc/unlink/
COPY --chmod=0555 database-entrypoint.sh /usr/local/bin/unlink-database
USER 10001:10001
ENV PGDATA=/var/lib/postgresql/data/pgdata
ENTRYPOINT ["/usr/local/bin/unlink-database"]
CMD []
