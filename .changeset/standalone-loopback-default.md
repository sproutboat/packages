---
"@sproutboat/toolchain": minor
---

A standalone binary now listens on 127.0.0.1 by default, where it used to listen on every interface. Set `SB_HOST=*` (or `SB_HOST=all`) to listen on all interfaces, the way workerd's `-s http=*:8080` does, or `SB_HOST=<address>` to bind one address (an IPv6 literal such as `::1` works too). `PORT` is unchanged. A binary started by systemd socket activation or by the `SIGUSR2` restart serves on the socket it is handed and ignores `SB_HOST`, so a `.socket` unit's `ListenStream=` still decides what that listener accepts. Anything that reaches the binary from outside its own machine (a container with a published port, Fly's proxy, a load balancer on another host) must set `SB_HOST=*`; a reverse proxy on the same machine needs nothing. The Dockerfile and `fly.toml` that `sproutboat build --standalone --deploy-files` writes set it from the CLI release that ships with this one.
