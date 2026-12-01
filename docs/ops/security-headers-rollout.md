# Public web security headers rollout (#225)

Hetzner applies this after strategist review and Rob's typed approval. The public checks that prompted this rollout found no audited headers on `/` or `/app`. On `/ai-game-master`, they found two frame and permissions policies, duplicate HSTS, nosniff, referrer and XSS headers, and one report-only CSP.

## Ownership

On the public HTTPS web vhost (`infiniterealms.app` and its `www` alias), nginx owns each header below for both static and proxied responses. nginx filters the Elysia copies from upstream responses and emits one canonical copy. Cloudflare must pass through the origin values for these hostnames. The separate API hostname is outside this rollout and continues to use the app's policy.

| Header | Owner on the public web vhost |
| --- | --- |
| `Content-Security-Policy-Report-Only` | nginx |
| `Strict-Transport-Security` | nginx |
| `X-Frame-Options` | nginx |
| `X-Content-Type-Options` | nginx |
| `Referrer-Policy` | nginx |
| `Permissions-Policy` | nginx |
| `X-XSS-Protection` | nginx |

The enforced `Content-Security-Policy` header stays absent. The report-only policy retains inline script allowances and sends violations to the existing Elysia collector at `/csp-report`. `DENY` matches the policy's `frame-ancestors 'none'`. The permissions list preserves the more restrictive of the two observed SEO values.

## Capture the live baseline

1. Run `sudo nginx -T` on Hetzner. In its output, identify the enabled port-443 server block or blocks serving the two public web names and the proxied location that actually handles `/ai-game-master`. Follow all includes and check `add_header`, `add_header_inherit`, `proxy_hide_header` and `proxy_pass_header` in the enclosing contexts. The tracked example does not show the live SEO proxy location.
2. Back up the active vhost files and every affected snippet to a timestamped directory outside nginx's include paths. Record which snippets are new. Keep the expanded config and pre-change HEAD output privately for rollback comparison.
3. Compare origin and public probes using the checks below. Inspect Cloudflare response header transforms and edge HSTS for the public web names. If Cloudflare also sets one of these headers, coordinate removal of that web-host rule under Rob's approval before declaring the rollout complete. Capture the prior rule settings for rollback. If a change would affect other hostnames, stop and bring the exact difference back for review.
4. Treat the before block below as the repo reference. The public response proves header values and counts, but cannot identify exact live directive lines or quoting. If the live config has additional header behavior, resolve the difference against the ownership table before reloading.

## Before and after directives

The tracked shared snippet before the change contains these complete directives.

```nginx
add_header X-Frame-Options "SAMEORIGIN" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-XSS-Protection "1; mode=block" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;
add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https: wss:; frame-ancestors 'none'; report-uri /csp-report" always;
```

Install the updated example as `/etc/nginx/snippets/infinite-realms-security-headers.conf`. These are all of its `add_header` directives after the change.

```nginx
add_header X-Frame-Options "DENY" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-XSS-Protection "1; mode=block" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()" always;
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;
add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https: wss:; frame-ancestors 'none'; report-uri /csp-report" always;
```

## Edit the public HTTPS vhost

Apply these changes in each port-443 web vhost identified above. Leave the port-80 redirect, separate API vhost, routing, proxy targets and TLS configuration as configured.

1. Replace existing declarations of the seven security headers in that server and its locations with the shared include at the placements below. Remove any other nginx additions of those same headers that would apply to this vhost, including SEO-only copies. If an existing snippet serves another vhost, remove its use for the web vhost or split the web-specific configuration. Preserve unrelated directives. Use nginx's default header inheritance for this vhost. If its nginx version supports `add_header_inherit` and a parent config explicitly uses `merge` or `off`, set `add_header_inherit on;` here and remove location-level overrides for this rollout.
2. Put the include and upstream filter at server level. These are the additions to that block.

   ```nginx
   include /etc/nginx/snippets/infinite-realms-security-headers.conf;

   proxy_hide_header Content-Security-Policy-Report-Only;
   proxy_hide_header Strict-Transport-Security;
   proxy_hide_header X-Frame-Options;
   proxy_hide_header X-Content-Type-Options;
   proxy_hide_header Referrer-Policy;
   proxy_hide_header Permissions-Policy;
   proxy_hide_header X-XSS-Protection;
   ```

3. Use the following final placement. A location's own `add_header` directives replace the inherited list under default inheritance. The SPA fallback internally redirects to `/index.html`, so both locations need the include.

   | Location in the HTTPS web vhost | Before in the repo example | After |
   | --- | --- | --- |
   | `location /` and `location = /index.html` | Cache headers and snippet include | One snippet include in each location alongside its existing cache headers. |
   | Static asset regex and nginx-served `location /health` | Local cache or content-type header and snippet include | One snippet include in each location with local `add_header` directives. |
   | Actual proxied `/ai-game-master` location | Live location absent from the example. The public response has duplicate headers. | Inherit the server include and filter. Remove SEO-only additions of the seven fields. If unrelated local `add_header` lines remain, include the snippet once in that location. |
   | Proxied public metadata routes (`pricing\|contact\|privacy\|terms`) and `location = /version` | Location-level snippet include | Remove the location include and inherit the server policy and filter, unless unrelated local `add_header` lines require the include. |
   | `/api/`, `/ws` and `location = /csp-report` on the public web vhost | No location-level snippet include | Inherit the server policy and filter. Keep the collector pointed at Elysia. |

   Check other nested or named locations in the expanded vhost. Keep exactly one effective snippet for each response location. Where a proxy location already defines its own `proxy_hide_header` or `proxy_pass_header`, put all seven hide directives in that location too and remove any pass override for the seven fields. Carry forward unrelated hide and pass entries inherited from `http` when adding the server-level filter, and preserve unrelated entries in locations.

4. Confirm that the public web vhost has an exact collector location. If it is missing, add the following from the tracked example, substituting the upstream already used for Elysia on that vhost. The location inherits the server policy and filter.

   ```nginx
   location = /csp-report {
       proxy_pass http://infiniterealms_backend;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```

5. Run `sudo nginx -t`. After it passes, reload with `sudo systemctl reload nginx`. Review service status and run the origin probes before public verification.

[Nginx header inheritance](https://nginx.org/en/docs/http/ngx_http_headers_module.html#add_header) · [Upstream header filtering](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_hide_header)

## Verify after reload

Use the same probes before and after. On Hetzner, probe its local nginx TLS listener with SNI. The command assumes the listener accepts loopback. If it is bound to a specific address, set `NGINX_LISTEN_ADDRESS` to that listener's address locally. From a public client, run the second command for the same hostnames. Keep the complete output so duplicates stay visible.

```bash
# Origin, on Hetzner
for path in / /app /index.html /ai-game-master /version; do
  printf '\n%s\n' "$path"
  curl -sSI --resolve "infiniterealms.app:443:${NGINX_LISTEN_ADDRESS:-127.0.0.1}" \
    "https://infiniterealms.app$path"
done

# Public edge
for path in / /app /index.html /ai-game-master /version; do
  printf '\n%s\n' "$path"
  curl -sSI "https://infiniterealms.app$path"
done
```

Repeat for `www` if it serves content. If `www` redirects, inspect the redirect separately and verify its destination. Check these results at the origin and the edge.

- `/`, `/app`, `/index.html` and `/ai-game-master` return 200. The static shell retains its no-cache policy and `/version` retains its baseline routing and status.
- Each of the seven headers appears exactly once with the after value above. An extra header line or a combined value containing a second policy is a failure. In particular, X-Frame-Options is exactly `DENY`, and report-only CSP includes `report-uri /csp-report` with both CDN hosts absent. The enforcing CSP field is absent.
- If the origin is correct and the public response differs, inspect Cloudflare transforms and cache state for the affected URLs before changing nginx again.

Verify that a body with no violation reaches the Elysia collector through the public hostname and returns 204.

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Content-Type: application/csp-report' --data '{}' \
  https://infiniterealms.app/csp-report
```

## Rollback

If validation fails and the deployed configuration cannot be corrected within the approved change, restore the saved vhost files and previous snippet contents. Remove newly created snippets after restoring the old include directives. Restore any Cloudflare web-host rule changed in this rollout to its saved settings. Run `sudo nginx -t` and reload with `sudo systemctl reload nginx` after validation passes. Repeat origin and public probes against the saved baseline and record the result on #225. Restoring nginx configuration cannot immediately undo an HSTS policy a browser has already cached.
