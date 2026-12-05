# Auth ingress setup

## Local-only access

Leave `TRUSTED_PROXIES` unset or blank. Run the app on a loopback-only port and
access it from the same host. The root Compose file binds port 3000 to
`127.0.0.1` for this setup. Set `APP_URL=http://127.0.0.1:3000` in the Compose
environment.

OpenTab ignores forwarded client addresses in this mode. All clients share the
same sign-in rate limit: three attempts in a 10-second window. A fourth request
gets HTTP 429, and other local users can be throttled until the window expires.

## Network access through a trusted reverse proxy

1. Make the HTTPS ingress the only network path to OpenTab. For a containerized
   proxy, connect it to the app over a private network and remove any host port
   publication for the app. A proxy on the same host can connect to a
   loopback-bound app port. Publish only the ingress to users.
2. Configure the public ingress to discard incoming `X-Forwarded-For` and set
   it from the client address the ingress observes. If there are multiple
   trusted hops, have subsequent proxies append only the upstream addresses
   they observe. Preserve the client address at the start of the resulting chain.
3. Set `TRUSTED_PROXIES` in the web service environment to a comma-separated
   list of the proxy hop addresses or narrow proxy-only CIDRs. For example,
   `TRUSTED_PROXIES=192.0.2.10,2001:db8:20::/64` uses documentation addresses;
   replace them with your deployment's proxy addresses. Include every trusted
   hop and keep client addresses outside the listed ranges. Hostnames,
   malformed entries, and all-address CIDRs are rejected.
4. Set the app URL to the public HTTPS address (`APP_URL` for root Compose,
   `NEXT_PUBLIC_APP_URL` for `docker/docker-compose.yml`) and recreate the web
   service with the new environment. Check that the origin port is unreachable
   from a client and that the ingress overwrites client-supplied forwarding
   headers.

OpenTab uses Better Auth's built-in in-memory limits in both modes. Its default
IPv6 policy groups addresses in the same `/64`. Each app instance has its own
counters, which reset when it restarts. Multiple replicas need shared rate-limit
storage to enforce a common limit; this setup does not configure that storage.
