Integration test server for apps/web/__tests__/mailbox-integration.test.ts

Only test data lives here: a throwaway certificate and a made-up user. Never
point the test at a real mail account.

1. Certificate (valid for 127.0.0.1 and localhost, 2 days):

   openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
     -keyout key.pem -out cert.pem -subj "/CN=localhost" \
     -addext "subjectAltName=IP:127.0.0.1,DNS:localhost"

2. Server (Dovecot official image, listens on 31143 (IMAP, STARTTLS) and 31993
   (IMAPS) inside the container). Put cert.pem and key.pem next to
   10-opentab-test.conf and passwd. The image reads its certificate from
   /etc/dovecot/ssl/tls.crt and /etc/dovecot/ssl/tls.key, so mount the two
   files under those names. Run from this directory:

   docker run --rm --name opentab-imap \
     -p 1143:31143 -p 1993:31993 \
     -v "$PWD/10-opentab-test.conf:/etc/dovecot/conf.d/10-opentab-test.conf:ro" \
     -v "$PWD/passwd:/etc/dovecot/passwd:ro" \
     -v "$PWD/cert.pem:/etc/dovecot/ssl/tls.crt:ro" \
     -v "$PWD/key.pem:/etc/dovecot/ssl/tls.key:ro" \
     dovecot/dovecot:latest

   Check that the container logs show it listening, and that a login works
   (for example with `openssl s_client -connect 127.0.0.1:1993`).

3. Test (from the repository root; the certificate is trusted through
   NODE_EXTRA_CA_CERTS, which must be set before node starts):

   MAILBOX_IT_HOST=127.0.0.1 MAILBOX_IT_TLS_PORT=1993 MAILBOX_IT_STARTTLS_PORT=1143 \
   MAILBOX_IT_USER=robot MAILBOX_IT_PASSWORD=it-password \
   NODE_EXTRA_CA_CERTS="$PWD/apps/web/__tests__/integration/dovecot/cert.pem" \
   pnpm --filter @opentab/web exec vitest run __tests__/mailbox-integration.test.ts

The test sets ALLOW_PRIVATE_MAILBOX_HOSTS itself. Do not commit cert.pem or
key.pem.
