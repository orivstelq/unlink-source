#define _GNU_SOURCE
/* Local Linux qualification control. Adds a leaf pin to native TLS; never
 * replaces libpq's verify-full or SCRAM/channel-binding authentication. */
#include <openssl/ssl.h>
#include <openssl/x509v3.h>
#include <dlfcn.h>
#include <pthread.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Legacy recipe stays exact; the separately reviewed Trixie recipe sets its
 * own exact OpenSSL ABI at compile time. Environment cannot change this. */
#ifndef UNLINK_OPENSSL_VERSION
#define UNLINK_OPENSSL_VERSION 0x30000160UL
#endif
static pthread_once_t once = PTHREAD_ONCE_INIT;
static int (*next_connect)(SSL *);
static void reject(void) {
    static const char message[] = "NATIVE_TLS_IDENTITY_REJECTED\n";
    (void)write(STDERR_FILENO, message, sizeof(message)-1);
    _exit(78);
}
static void resolve_connect(void) {
    next_connect = (int (*)(SSL *))dlsym(RTLD_NEXT, "SSL_connect");
    if (!next_connect) reject();
}
static void require_value(const char *name,const char *value) {
    const char *actual=getenv(name);if(!actual || strcmp(actual,value)!=0) reject();
}
/* The clients DT_NEEDED this library; a missing/unloadable verifier is fatal
 * before main. -Bsymbolic-functions keeps this comparison bound to our symbol. */
static void configuration(void) {
    require_value("PGSSLMODE","verify-full");
    require_value("PGCHANNELBINDING","require");
    require_value("PGREQUIREAUTH","scram-sha-256");
    require_value("PGSSLMINPROTOCOLVERSION","TLSv1.3");
    require_value("PGSSLMAXPROTOCOLVERSION","TLSv1.3");
    require_value("PGGSSENCMODE","disable");
    require_value("PGPORT","5432");
    const char *host=getenv("PGHOST"), *expected=getenv("UNLINK_NATIVE_PEER_SHA256"),
      *hostname=getenv("UNLINK_NATIVE_HOSTNAME"), *receipt=getenv("UNLINK_NATIVE_TLS_RECEIPT");
    if(!host || !hostname || strcmp(host,hostname)!=0 || !*host || strpbrk(host,"/, :") ||
       !expected || strlen(expected)!=64 || strspn(expected,"0123456789ABCDEF")!=64 ||
       !receipt || strncmp(receipt,"/work/recovery-",15)!=0) reject();
    const char *forbidden[]={"PGHOSTADDR","PGSERVICE","PGSERVICEFILE","PGPASSWORD","PGOPTIONS",
      "LD_PRELOAD","LD_AUDIT","OPENSSL_CONF","OPENSSL_MODULES",NULL};
    for(unsigned int n=0;forbidden[n];n++) if(getenv(forbidden[n])) reject();
}
__attribute__((constructor)) static void initialize(void) {
    configuration();
    if(dlsym(RTLD_DEFAULT,"SSL_connect")!=(void *)SSL_connect ||
       OpenSSL_version_num()!=UNLINK_OPENSSL_VERSION) reject(); /* exact recipe-approved OpenSSL ABI */
    int (*version)(void)=(int (*)(void))dlsym(RTLD_DEFAULT,"PQlibVersion");
    if(!version || version()!=180007) reject();
}
int SSL_connect(SSL *ssl) {
    configuration();
    if (pthread_once(&once, resolve_connect) != 0) reject();
    int result = next_connect(ssl);
    if (result != 1) return result; /* Preserve OpenSSL's nonblocking semantics. */
    const char *expected = getenv("UNLINK_NATIVE_PEER_SHA256");
    const char *hostname = getenv("UNLINK_NATIVE_HOSTNAME");
    const char *receipt = getenv("UNLINK_NATIVE_TLS_RECEIPT");
    if (!expected || strlen(expected)!=64 || strspn(expected,"0123456789ABCDEF")!=64 ||
        !hostname || !*hostname || !receipt || strncmp(receipt,"/work/recovery-",15)!=0) reject();
    if (!(SSL_get_verify_mode(ssl) & SSL_VERIFY_PEER) ||
        SSL_get_verify_result(ssl)!=X509_V_OK || SSL_session_reused(ssl) ||
        strcmp(SSL_get_version(ssl),"TLSv1.3")!=0) reject();
    X509 *peer = SSL_get0_peer_certificate(ssl);
    unsigned char digest[EVP_MAX_MD_SIZE]; unsigned int length=0;
    if (!peer || X509_check_host(peer,hostname,0,
          X509_CHECK_FLAG_NO_WILDCARDS|X509_CHECK_FLAG_NEVER_CHECK_SUBJECT,NULL)!=1 ||
        !X509_digest(peer,EVP_sha256(),digest,&length) || length!=32) reject();
    int (*pq_version)(void)=(int (*)(void))dlsym(RTLD_DEFAULT,"PQlibVersion");
    if(!pq_version || pq_version()!=180007) reject();
    int libpq_version=pq_version();
    char actual[65];
    for (unsigned int n=0;n<32;n++) snprintf(actual+2*n,3,"%02X",digest[n]);
    if (CRYPTO_memcmp(actual,expected,64)!=0) reject();
    /* The parent precreates this private tmpfs file. Never publish secrets. */
    int fd=open(receipt,O_WRONLY|O_APPEND|O_NOFOLLOW|O_CLOEXEC);
    struct stat meta;
    if(fd<0) reject();
    while(flock(fd,LOCK_EX)!=0) if(errno!=EINTR) reject();
    if (fstat(fd,&meta)!=0 || !S_ISREG(meta.st_mode) ||
        meta.st_uid!=geteuid() || (meta.st_mode&077)!=0 || meta.st_size>8192) reject();
    char record[256];int bytes=snprintf(record,sizeof(record),
      "{\"fingerprint\":\"%s\",\"protocol\":\"TLSv1.3\",\"resumed\":false,\"caVerified\":true,\"hostnameVerified\":true,\"libpqVersion\":%d}\n",actual,libpq_version);
    if (bytes<0 || (size_t)bytes>=sizeof(record)) reject();
    int offset=0;
    while(offset<bytes) {
        ssize_t written=write(fd,record+offset,(size_t)(bytes-offset));
        if(written<0 && errno==EINTR) continue;
        if(written<=0) reject();
        offset+=(int)written;
    }
    if (close(fd)!=0) reject();
    return result; /* libpq still must authenticate with channel_binding=require. */
}
