import { createRequire } from "node:module";
import z from "@deepseek-ai/schemastery";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { BlockList, connect, isIP } from "node:net";
import { createServer, request } from "node:http";
import { homedir, hostname, networkInterfaces } from "node:os";
import { access, chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { isMap, isScalar, isSeq, parse, parseDocument } from "yaml";
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { Context } from "@deepseek-ai/cordis";
import { WIDER_MODES } from "@deepseek-ai/dsh-sandbox";
import { execFile, spawn } from "node:child_process";
import { constants, createReadStream, createWriteStream, existsSync, lstatSync } from "node:fs";
import { Buffer as Buffer$1 } from "node:buffer";
import { setTimeout as setTimeout$1 } from "node:timers/promises";
import { AttachmentId } from "@deepseek-ai/dsh-attachment";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
//#region \0rolldown/runtime.js
var __commonJSMin = (cb, mod) => () => (mod || (cb((mod = { exports: {} }).exports, mod), cb = null), mod.exports);
var __require = /* #__PURE__ */ (() => createRequire(import.meta.url))();
//#endregion
//#region package.json
var version = "0.109.4";
//#endregion
//#region src/constants.ts
/**
* Brand a settings-namespace string. DSH 0.1.2 removed the exported
* `settingsNamespace()` helper (f4e49ccf8f moved shared values behind service
* APIs; DSH itself now just uses string literals). It was only a format check
* plus a type cast, so we inline the exact same contract here and stop
* importing it — one owner for every namespace the plugin brands.
* @param value - the namespace id (lowercase, digits, dashes).
* @returns the branded namespace.
*/
const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/;
function settingsNamespace(value) {
	if (!NAMESPACE_PATTERN.test(value)) throw new TypeError(`settings namespace "${value}" must match ${String(NAMESPACE_PATTERN)}`);
	return value;
}
/**
* Build-stamped plugin version, echoed by the config route. The browser half
* carries the same value from the same build; a mismatch (or an unreachable
* route) tells the UI the running DSH process predates the installed plugin,
* so it can say "restart DSH" instead of silently disabling the toggles.
*/
const PLUGIN_VERSION = version;
/** Settings namespace: one section carries every YPuddin toolbox feature. */
const SETTINGS_NAMESPACE = settingsNamespace("ypuddin-dsh-tools");
/** Web route the browser half reads and writes this plugin's settings through. */
const CONFIG_ROUTE_PATH = "/ypuddin/settings";
/** The loopback host the proxy rewrites this-machine authorities to. */
const LOOPBACK_HOST = "127.0.0.1";
/** Largest accepted config-route PUT body: the small settings section never comes close. */
const MAX_CONFIG_BODY_BYTES = 4096;
//#endregion
//#region src/hostnames.ts
/**
* This-machine identity: the hostnames a browser legitimately uses to reach
* this host, and the loopback authority a matching request is rewritten to.
*
* Shared by two callers that must agree on "is this one of our own names":
* the reverse proxy (which rewrites a matching `Host`/`Origin` to loopback) and
* the config-route tier classifier (loopback vs own-name vs foreign). A `Host`
* outside this set is someone else's name (a DNS-rebinding attacker's domain),
* so it is never rewritten and DSH's `/api` fence refuses it.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/hostnames
*/
/** Whether a URL hostname (brackets stripped) names the loopback authority. */
function isLoopbackHostname(hostname) {
	if (hostname === "localhost" || hostname === "::1") return true;
	const parts = hostname.split(".");
	return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}
/** IPv6 URL hostnames arrive bracketed; the interface and loopback checks compare bare literals. */
function bareHostname(hostname) {
	return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}
/**
* The names by which a browser legitimately reaches THIS machine: loopback,
* every non-internal interface literal, and the host's own name. A `Host`
* outside this set is someone else's name (a DNS-rebinding attacker's domain),
* so it is never rewritten and the /api fence refuses it.
* @returns lowercased own-authority hostnames.
*/
function sampleOwnHostnames() {
	const names = /* @__PURE__ */ new Set();
	for (const iface of Object.values(networkInterfaces()).flat()) if (iface !== void 0 && !iface.internal) names.add(iface.address.toLowerCase());
	const own = hostname().toLowerCase();
	names.add(own);
	if (!own.endsWith(".local")) names.add(`${own}.local`);
	return names;
}
/**
* The loopback authority to rewrite a request's `Host` to, or undefined when
* the Host is not one of this machine's names (left unchanged for the fence).
* @param host - the request `Host` header.
* @param ownHostnames - this machine's own authority names.
* @returns `127.0.0.1[:port]` (port preserved from the original Host) or undefined.
*/
function loopbackTargetFor(host, ownHostnames) {
	if (host === void 0) return void 0;
	let url;
	try {
		url = new URL(`http://${host}`);
	} catch {
		return;
	}
	const bare = bareHostname(url.hostname).toLowerCase();
	if (!isLoopbackHostname(bare) && !ownHostnames.has(bare)) return void 0;
	return url.port === "" ? LOOPBACK_HOST : `${LOOPBACK_HOST}:${url.port}`;
}
//#endregion
//#region src/remote-access.ts
/**
* 远程访问 — allowlisted remote access to the DSH Web panel.
*
* The DSH webserver keeps its loopback bind. When enabled, this feature opens a
* host-side HTTP/WebSocket proxy on `0.0.0.0:<port>` that:
*
*  1. accepts a TCP connection only when the client's source IP matches the
*     allowlist (exact IP or CIDR) — anything else is destroyed at accept;
*  2. for requests whose `Host` names this machine (loopback, one of its own
*     IP literals, or its hostname), rewrites `Host` and `Origin` to the
*     loopback authority before forwarding to the loopback webserver. That
*     rewrite is what makes an allowlisted remote browser equivalent to a
*     local one: DSH pins its privileged `/api` methods (settings, model
*     discovery, credentials) to a loopback `Host`, so without it a LAN
*     browser could open sessions but not read or edit configuration.
*
* Rewriting only this-machine Host values keeps DSH's DNS-rebinding defense
* intact: an attacker's domain is not one of our names, so it is forwarded
* unchanged and the /api fence still refuses it. The plugin's own config route
* is deliberately NOT rewritten, so changing who may connect stays a decision
* made from the physical machine.
*
* Two client shims are injected into the served index so the panel works over
* plain LAN HTTP (both no-ops for a local secure-context browser): a
* `crypto.randomUUID` polyfill for the insecure origin, and an `isLoopback`
* override that stops DSH degrading every settings scope to memory-only.
*
* Settings apply live: toggling `enabled`, changing `port`, or editing
* `allowedClientIps` reconfigures the proxy without restarting DSH. It is
* fail-closed — an empty allowlist means no listener even when enabled.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/remote-access
*/
/** The remote-access field names — the "who may connect" decision, writable only from the physical machine. */
const REMOTE_ACCESS_FIELDS = /* @__PURE__ */ new Set([
	"enabled",
	"port",
	"allowedClientIps"
]);
/**
* In-process handoff headers carrying the client's original Host and remote-peer
* fact across the loopback hop on `/ypuddin/settings` so upstream DSH 0.3.0
* route auth sees a trusted loopback authority + cookie while `config-route`
* still enforces the `local` vs `remote` trust boundary. Stripped on entry and
* authenticated by an ephemeral per-process secret so external callers cannot spoof them.
*/
const PROXY_ORIG_HOST_HEADER = "x-ypuddin-proxy-host";
const PROXY_REMOTE_PEER_HEADER = "x-ypuddin-proxy-remote";
const PROXY_SECRET_HEADER = "x-ypuddin-proxy-secret";
const PROXY_INTERNAL_SECRET = randomBytes(32).toString("hex");
/**
* Parse one allowlist entry.
* @param entry - exact IP (`192.168.1.20`, `2001:db8::1`) or CIDR (`192.168.1.0/24`).
* @returns the parsed rule, or undefined when the entry is not a valid IP or CIDR.
*/
function parseAllowlistEntry(entry) {
	const [address, prefixText, ...rest] = entry.split("/");
	if (address === void 0 || address.length === 0 || rest.length > 0) return void 0;
	const ipVersion = isIP(address);
	if (ipVersion === 0) return void 0;
	const family = ipVersion === 4 ? "ipv4" : "ipv6";
	if (prefixText === void 0) return {
		address,
		family
	};
	if (!/^\d{1,3}$/.test(prefixText)) return void 0;
	const prefix = Number(prefixText);
	if (prefix > (ipVersion === 4 ? 32 : 128)) return void 0;
	return {
		address,
		family,
		prefix
	};
}
/**
* Cross-field settings validation the schema cannot express; a bad entry
* refuses the write instead of silently disabling the proxy.
* @param value - the resolved section.
*/
function validateRemoteAccessSettings(value) {
	for (const entry of value.allowedClientIps) if (parseAllowlistEntry(entry) === void 0) throw new Error(`allowedClientIps entry ${JSON.stringify(entry)} is not an IP address or CIDR range (examples: 192.168.1.20, 192.168.1.0/24, 2001:db8::1)`);
}
/**
* Strip the IPv4-mapped IPv6 prefix so IPv4 rules match peers reported as
* `::ffff:a.b.c.d` (dual-stack listeners report IPv4 peers that way).
* @param remoteAddress - the socket's reported peer address.
* @returns the address in the family its rules are written for.
*/
function normalizeRemoteAddress(remoteAddress) {
	const lower = remoteAddress.toLowerCase();
	return lower.startsWith("::ffff:") && isIP(lower.slice(7)) === 4 ? lower.slice(7) : remoteAddress;
}
/**
* Compile the allowlist into a per-connection predicate.
* @param entries - allowlist entries (invalid ones are skipped; the settings validator refuses them before storage).
* @returns whether a peer address is admitted.
*/
function buildAllowMatcher(entries) {
	const list = new BlockList();
	let rules = 0;
	for (const entry of entries) {
		const rule = parseAllowlistEntry(entry);
		if (rule === void 0) continue;
		if (rule.prefix === void 0) list.addAddress(rule.address, rule.family);
		else list.addSubnet(rule.address, rule.prefix, rule.family);
		rules += 1;
	}
	if (rules === 0) return () => false;
	return (remoteAddress) => {
		if (remoteAddress === void 0) return false;
		const normalized = normalizeRemoteAddress(remoteAddress);
		const ipVersion = isIP(normalized);
		if (ipVersion === 0) return false;
		return list.check(normalized, ipVersion === 4 ? "ipv4" : "ipv6");
	};
}
/**
* DSH 0.1.2+ browser-session authentication (client-connection/browser-auth.ts):
* the launch token rides `/?token=…`, and a valid one mints an authority-bound
* signed cookie whose name starts with this prefix. Constants only; the token
* value is read at runtime from the `connection` service.
*/
const TOKEN_QUERY = "token";
const AUTH_COOKIE_PREFIX = "dsh-auth-";
/** The combined shim script injected into the served index (both no-ops for a local browser). */
const CLIENT_SHIMS = `<script>(function(){try{var h=location.hostname;if(h==="localhost"||h==="[::1]"||/^127(.d{1,3}){3}\$/.test(h))return;var t=globalThis.__DSH_TRANSPORT__;if(!t){globalThis.__DSH_TRANSPORT__={ownsHost:true};}else if(t.ownsHost!==true){t.ownsHost=true;}}catch(e){}})();(function(){try{var c=globalThis.crypto;if(c&&typeof c.randomUUID!=="function"&&typeof c.getRandomValues==="function"){c.randomUUID=function(){var b=c.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;var s=[];for(var i=0;i<16;i++){s.push((b[i]+256).toString(16).slice(1));}return s[0]+s[1]+s[2]+s[3]+"-"+s[4]+s[5]+"-"+s[6]+s[7]+"-"+s[8]+s[9]+"-"+s[10]+s[11]+s[12]+s[13]+s[14]+s[15];};}}catch(e){}})();<\/script>`;
/**
* Inject the client shims as the first thing in <head> so they run before the
* app bundle boots (the isLoopback wrap must precede the module registrations,
* the UUID polyfill the first RPC id). Both guard themselves, so a local
* secure-context browser is unaffected.
* @param html - the index.html body.
* @returns the body with the shims injected.
*/
function injectClientShims(html) {
	if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => `${match}${CLIENT_SHIMS}`);
	return `${CLIENT_SHIMS}${html}`;
}
/** The reverse proxy: one listener at a time, reconfigured live from settings. */
var RemoteAccessProxy = class {
	ctx;
	allow = () => false;
	allowlistKey;
	ownHostnames = /* @__PURE__ */ new Set();
	server;
	listeningPort;
	/**
	* The DSH browser-session cookie (`name=value`) the proxy injects into
	* forwarded requests so an allowlisted remote client clears the 0.1.2+ native
	* auth fence without ever seeing the launch token. undefined = not obtained,
	* or a pre-0.1.2 DSH with no native auth (nothing to inject — old behavior).
	*/
	authCookie;
	/** Startup-order retry: connection/auth may not be live when the proxy opens. */
	mintTimer;
	listenTimer;
	desiredPort;
	warnedEmptyAllowlist = false;
	sockets = /* @__PURE__ */ new Map();
	/** Serializes listener open/close so rapid settings changes cannot interleave. */
	tail = Promise.resolve();
	constructor(ctx) {
		this.ctx = ctx;
	}
	/**
	* Reconcile the proxy with the next settings value. Allowlist changes apply
	* to the live listener immediately; enabled/port changes close and reopen it.
	* @param settings - the resolved settings section.
	*/
	sync(settings) {
		const key = settings.allowedClientIps.join("\n");
		if (key !== this.allowlistKey) {
			this.allowlistKey = key;
			this.allow = buildAllowMatcher(settings.allowedClientIps);
			for (const [socket, address] of this.sockets) if (!this.allow(address)) socket.destroy();
		}
		if (!settings.enabled) for (const socket of this.sockets.keys()) socket.destroy();
		if (settings.enabled && settings.allowedClientIps.length === 0) {
			if (!this.warnedEmptyAllowlist) {
				this.warnedEmptyAllowlist = true;
				this.ctx.logger.warn("remote access is enabled but allowedClientIps is empty; staying closed (fail-closed)");
			}
		} else this.warnedEmptyAllowlist = false;
		const wantPort = settings.enabled && settings.allowedClientIps.length > 0 ? settings.port : void 0;
		this.desiredPort = wantPort;
		this.enqueue(async () => {
			if (this.listeningPort === wantPort) return;
			await this.close();
			if (wantPort !== void 0) await this.listen(wantPort);
		});
	}
	/**
	* Close the listener and every proxied connection.
	* @returns settlement after the proxy is fully closed.
	*/
	stop() {
		this.desiredPort = void 0;
		this.enqueue(() => this.close());
		return this.tail;
	}
	enqueue(op) {
		this.tail = this.tail.then(op).catch((err) => {
			this.ctx.logger.error(err instanceof Error ? err : new Error(String(err)));
		});
	}
	async listen(port) {
		if (this.desiredPort !== port) return;
		if (this.ctx.webServer.protocol === "https:" || this.ctx.webServer.host !== void 0 && this.ctx.webServer.host !== "127.0.0.1") {
			this.ctx.logger.error("remote access requires the DSH web server to listen on http://127.0.0.1; check the webServer host and TLS settings");
			return;
		}
		const targetPort = this.ctx.webServer.port;
		if (targetPort === void 0) {
			this.listenTimer = setTimeout(() => {
				this.listenTimer = void 0;
				this.enqueue(() => this.listen(port));
			}, 100);
			return;
		}
		if (port === targetPort) {
			this.ctx.logger.error(`remote access port ${String(port)} equals the DSH web port; pick another port`);
			return;
		}
		this.ownHostnames = sampleOwnHostnames();
		await this.refreshAuthCookie(port, targetPort);
		if (this.desiredPort !== port) return;
		const server = createServer((req, res) => {
			this.handleRequest(req, res, targetPort);
		});
		server.on("connection", (socket) => {
			if (!this.allow(socket.remoteAddress)) socket.destroy();
			else this.track(socket, socket.remoteAddress);
		});
		server.on("upgrade", (req, socket, head) => {
			this.handleUpgrade(req, socket, head, targetPort);
		});
		server.on("clientError", (_err, socket) => {
			socket.destroy();
		});
		try {
			await new Promise((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, "0.0.0.0", () => {
					server.off("error", reject);
					resolve();
				});
			});
		} catch (err) {
			this.ctx.logger.error(`remote access listener failed to bind 0.0.0.0:${String(port)}`);
			this.ctx.logger.error(err instanceof Error ? err : new Error(String(err)));
			return;
		}
		server.on("error", (err) => {
			this.ctx.logger.error(err);
		});
		this.server = server;
		this.listeningPort = port;
		this.ctx.logger.info(`remote access: proxying 0.0.0.0:${String(port)} -> 127.0.0.1:${String(targetPort)} (allowlisted clients only)`);
		if (this.authCookie === void 0) this.scheduleMintRetry(port, targetPort, 1);
	}
	scheduleMintRetry(listenPort, targetPort, attempt) {
		if (this.server === void 0) return;
		if (attempt > 30) {
			this.ctx.logger.warn("remote access: could not mint a native auth cookie after 60s; remote clients will see 401 on a dsh build that requires cookie auth");
			return;
		}
		if (this.mintTimer !== void 0) clearTimeout(this.mintTimer);
		this.mintTimer = setTimeout(() => {
			this.mintTimer = void 0;
			this.refreshAuthCookie(listenPort, targetPort).then(() => {
				if (this.authCookie === void 0) this.scheduleMintRetry(listenPort, targetPort, attempt + 1);
			});
		}, 2e3);
	}
	async close() {
		if (this.listenTimer !== void 0) {
			clearTimeout(this.listenTimer);
			this.listenTimer = void 0;
		}
		const server = this.server;
		this.server = void 0;
		this.listeningPort = void 0;
		this.authCookie = void 0;
		if (this.mintTimer !== void 0) {
			clearTimeout(this.mintTimer);
			this.mintTimer = void 0;
		}
		if (server === void 0) return;
		const closed = new Promise((resolve) => {
			server.close(() => {
				resolve();
			});
		});
		server.closeAllConnections();
		for (const socket of this.sockets.keys()) socket.destroy();
		await closed;
		this.ctx.logger.info("remote access: listener closed");
	}
	/**
	* Exchange this process's launch token for a browser-session cookie bound to
	* the proxy's own authority and cache it for injection. DSH 0.1.2 gates the
	* index and every `/api` call behind an authority-bound signed cookie minted
	* from a per-process launch token a remote browser never sees. The proxy
	* rewrites every this-machine Host to `127.0.0.1:<proxyPort>`, so one cookie
	* bound to that authority clears the fence for every allowlisted remote — the
	* IP allowlist stays the only gate, and the remote browser needs no token. A
	* build without native auth (the `connection` service lacks `authenticatedUrl`)
	* leaves the cookie undefined and nothing is injected, preserving pre-0.1.2
	* behavior. Read live via ctx.get so an old composition simply no-ops.
	* @param listenPort - the proxy's own listen port (the authority's port after Host rewrite).
	* @param targetPort - the loopback DSH web port to exchange against.
	*/
	async refreshAuthCookie(listenPort, targetPort) {
		this.authCookie = void 0;
		const authority = `${LOOPBACK_HOST}:${String(listenPort)}`;
		const baseUrl = `http://${authority}`;
		let token;
		if (typeof this.ctx.emit === "function") {
			const entries = [];
			try {
				this.ctx.emit(this.ctx.webServer, "webserver/entry-url", baseUrl, entries);
			} catch {}
			for (const entry of entries) try {
				const found = new URL(entry.url).searchParams.get(TOKEN_QUERY);
				if (found !== null && found.length > 0) {
					token = found;
					break;
				}
			} catch {}
		}
		if (token === void 0) {
			const connection = this.ctx.get("connection");
			if (typeof connection?.authenticatedUrl === "function") try {
				token = new URL(connection.authenticatedUrl(baseUrl)).searchParams.get(TOKEN_QUERY) ?? void 0;
			} catch {
				token = void 0;
			}
		}
		if (token === void 0 || token.length === 0) return;
		const bearer = token;
		this.authCookie = await new Promise((resolve) => {
			const upstream = request({
				host: LOOPBACK_HOST,
				port: targetPort,
				method: "GET",
				path: `/?${TOKEN_QUERY}=${encodeURIComponent(bearer)}`,
				headers: { host: authority },
				agent: false
			}, (res) => {
				res.resume();
				for (const entry of res.headers["set-cookie"] ?? []) {
					const pair = entry.split(";", 1)[0];
					if (pair.startsWith(AUTH_COOKIE_PREFIX)) {
						resolve(pair.trim());
						return;
					}
				}
				resolve(void 0);
			});
			upstream.on("error", () => {
				resolve(void 0);
			});
			upstream.end();
		});
		if (this.authCookie !== void 0) this.ctx.logger.info("remote access: minted native browser-session cookie for injected auth");
	}
	/**
	* Rewrite Host/Origin to loopback and inject the minted native auth cookie
	* for this machine's names. For `/ypuddin/settings`, also stamp the original
	* Host and remote-peer marker with the per-process secret so `config-route`
	* preserves its `local` vs `remote` trust boundary even after upstream DSH
	* 0.3.0 route auth validates the loopback Host + cookie.
	*/
	rewriteHeaders(headers, path, remoteAddress) {
		const clean = { ...headers };
		delete clean[PROXY_ORIG_HOST_HEADER];
		delete clean[PROXY_REMOTE_PEER_HEADER];
		delete clean[PROXY_SECRET_HEADER];
		const target = loopbackTargetFor(headers.host, this.ownHostnames);
		if (target === void 0) return clean;
		const next = {
			...clean,
			host: target
		};
		if (this.authCookie !== void 0) {
			const cookieName = this.authCookie.slice(0, this.authCookie.indexOf("="));
			const existing = typeof headers.cookie === "string" ? headers.cookie : "";
			if (!existing.split(";").some((seg) => seg.trim().startsWith(`${cookieName}=`))) next.cookie = existing.length > 0 ? `${existing}; ${this.authCookie}` : this.authCookie;
		}
		if (typeof headers.origin === "string") try {
			const origin = new URL(headers.origin);
			origin.hostname = LOOPBACK_HOST;
			next.origin = origin.origin;
		} catch {}
		if (path.startsWith("/ypuddin/settings")) {
			next[PROXY_SECRET_HEADER] = PROXY_INTERNAL_SECRET;
			if (typeof headers.host === "string") next[PROXY_ORIG_HOST_HEADER] = headers.host;
			if (remoteAddress !== void 0 && !isLoopbackHostname(normalizeRemoteAddress(remoteAddress).toLowerCase())) next[PROXY_REMOTE_PEER_HEADER] = "1";
		}
		return next;
	}
	/** Check the original authority before injecting authentication or rewriting it. */
	acceptsHeaders(headers) {
		if (headers["sec-fetch-site"] === "cross-site") return false;
		if (typeof headers.host !== "string" || loopbackTargetFor(headers.host, this.ownHostnames) === void 0) return false;
		try {
			const host = new URL(`http://${headers.host}`);
			if (host.username || host.password || host.pathname !== "/" || host.search || host.hash) return false;
			if (Number(host.port || "80") !== this.listeningPort) return false;
			if (headers.origin === void 0) return true;
			if (typeof headers.origin !== "string") return false;
			const origin = new URL(headers.origin);
			return origin.origin === host.origin && headers.origin === origin.origin;
		} catch {
			return false;
		}
	}
	handleRequest(req, res, targetPort) {
		if (!this.allow(req.socket.remoteAddress)) {
			req.socket.destroy();
			return;
		}
		if (!this.acceptsHeaders(req.headers)) {
			res.writeHead(403);
			res.end("forbidden");
			return;
		}
		const headers = this.rewriteHeaders(req.headers, req.url ?? "/", req.socket.remoteAddress);
		const upstream = request({
			host: LOOPBACK_HOST,
			port: targetPort,
			method: req.method,
			path: req.url,
			headers,
			agent: false
		}, (upstreamRes) => {
			res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
			upstreamRes.pipe(res);
		});
		upstream.on("error", () => {
			if (!res.headersSent) res.writeHead(502);
			res.end();
		});
		res.once("close", () => {
			upstream.destroy();
		});
		req.once("aborted", () => {
			upstream.destroy();
		});
		req.pipe(upstream);
	}
	handleUpgrade(req, socket, head, targetPort) {
		if (!this.allow(req.socket.remoteAddress)) {
			socket.destroy();
			return;
		}
		if (!this.acceptsHeaders(req.headers)) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
			return;
		}
		const headers = this.rewriteHeaders(req.headers, req.url ?? "/", req.socket.remoteAddress);
		const upstream = connect({
			host: LOOPBACK_HOST,
			port: targetPort
		});
		this.track(upstream, req.socket.remoteAddress);
		upstream.once("connect", () => {
			let handshake = `${req.method ?? "GET"} ${req.url ?? "/"} HTTP/${req.httpVersion}\r\n`;
			for (const [key, value] of Object.entries(headers)) {
				if (value === void 0) continue;
				for (const item of Array.isArray(value) ? value : [value]) handshake += `${key}: ${item}\r\n`;
			}
			handshake += "\r\n";
			upstream.write(handshake);
			if (head.length > 0) upstream.write(head);
			upstream.pipe(socket);
			socket.pipe(upstream);
		});
		const drop = () => {
			socket.destroy();
			upstream.destroy();
		};
		socket.on("error", drop);
		upstream.on("error", drop);
		socket.on("close", drop);
		upstream.on("close", drop);
	}
	track(socket, address) {
		this.sockets.set(socket, address);
		socket.once("close", () => {
			this.sockets.delete(socket);
		});
	}
};
/**
* Install remote access: inject the insecure-context client shims into the
* served index, and run the reverse proxy reconciled live against the settings
* value. Mounted inside an `ctx.effect`, whose disposer this returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (remote-access fields included).
* @returns the disposer tearing the shims and proxy down.
*/
function installRemoteAccess(ctx, scope) {
	const untap = ctx.webServer.tapIndex(injectClientShims);
	const proxy = new RemoteAccessProxy(ctx);
	const unwatch = scope.watch((next) => {
		proxy.sync(next);
	});
	proxy.sync(scope.get());
	return async () => {
		untap();
		unwatch();
		await proxy.stop();
	};
}
//#endregion
//#region src/settings-compat.ts
/**
* The small settings seam shared by the toolbox host features.
*
* DSH 0.1.7 replaced `ctx.settings.register()` scopes with Config fields whose
* values are `Volatile<T>` references. Keeping the feature modules on this
* narrow scope face makes the migration explicit and leaves their live
* reconciliation logic unchanged.
*/
const configurationTasks = new AsyncResource("ypuddin-config-followup");
function afterConfigChange(operation, ctx) {
	const schedule = () => new Promise((resolve, reject) => {
		setImmediate(() => {
			Promise.resolve().then(operation).then(resolve, reject);
		});
	});
	const hmr = ctx?.get("hmr");
	return typeof hmr?.executing?.exit === "function" ? hmr.executing.exit(schedule) : configurationTasks.runInAsyncScope(schedule);
}
function isVolatile(value) {
	return typeof value === "object" && value !== null && typeof value.get === "function";
}
/** Unwrap a resolved Config object without depending on Cordis's Volatile type at runtime. */
function plainConfig(value) {
	if (isVolatile(value)) return plainConfig(value.get());
	if (Array.isArray(value)) return value.map(plainConfig);
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plainConfig(child)]));
	return value;
}
function settingsOf(ctx) {
	if (typeof ctx?.get !== "function") return void 0;
	return ctx.get("settings");
}
/** Adapt a 0.1.7 Config object to the scope face used by toolbox features. */
function createSettingsScope(ctx, config) {
	const read = () => plainConfig(config);
	const service = settingsOf(ctx);
	return {
		get: read,
		watch: (listener) => {
			return ctx.on("loader/volatile-update", () => {
				listener(read());
			});
		},
		update: async (patch) => {
			const namespace = ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE;
			if (typeof service?.mutate === "function") {
				const ops = Object.entries(patch).map(([key, value]) => ({
					op: "set",
					path: [key],
					value
				}));
				await afterConfigChange(() => service.mutate(namespace, ops), ctx);
			} else {
				if (typeof service?.update !== "function") throw new Error("DSH settings service does not support live updates");
				await afterConfigChange(() => service.update(namespace, patch), ctx);
			}
		}
	};
}
/** Read another plugin's resolved settings section in the 0.1.7 settings service. */
function readSettingsNamespace(ctx, namespace, view = "value") {
	const value = (settingsOf(ctx)?.describe?.().find((entry) => entry.ns === namespace))?.[view];
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Capture the native optimistic-write revision along with a synchronous read. */
function settingsRevision(ctx, namespace) {
	return settingsOf(ctx)?.describe?.().find((entry) => entry.ns === namespace)?.revision;
}
/** Apply path-addressed updates to another plugin's volatile settings. */
async function mutateSettingsNamespace(ctx, namespace, ops, expectedRevision) {
	const service = settingsOf(ctx);
	if (typeof service?.mutate !== "function") throw new Error("DSH settings service does not support path mutations");
	await afterConfigChange(() => service.mutate(namespace, ops, expectedRevision), ctx);
}
/** Merge-update another plugin's volatile settings section. */
async function updateSettingsNamespace(ctx, namespace, patch, expectedRevision) {
	const service = settingsOf(ctx);
	if (typeof service?.update !== "function") throw new Error("DSH settings service does not support section updates");
	await afterConfigChange(() => service.update(namespace, patch, expectedRevision), ctx);
}
//#endregion
//#region src/effort-route.ts
const PREFIX = "yp-effort-v1-";
function effortRouteId(value) {
	return PREFIX + Array.from(new TextEncoder().encode(JSON.stringify(value)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function parseEffortRoute(id) {
	if (!id.startsWith(PREFIX)) return void 0;
	const hex = id.slice(13);
	if (hex.length > 8192 || !/^(?:[0-9a-f]{2})+$/.test(hex)) return void 0;
	try {
		const row = JSON.parse(new TextDecoder().decode(Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16))));
		if (![
			row.provider,
			row.model,
			row.key,
			row.wire
		].every((v) => typeof v === "string" && v.length > 0 && v.length <= 500)) return void 0;
		if (row.provider.startsWith(PREFIX) || ![
			"minimal",
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		].includes(row.key)) return void 0;
		return row;
	} catch {
		return;
	}
}
//#endregion
//#region src/model-catalog.ts
function listConfiguredModels(ctx) {
	const settings = readSettingsNamespace(ctx, settingsNamespace("llm-pi-ai"));
	return Object.entries(settings?.providers ?? {}).flatMap(([provider, config]) => parseEffortRoute(provider) !== void 0 ? [] : (config.models ?? []).flatMap((entry) => !entry.id ? [] : [{
		key: `${provider}/${entry.id}`,
		provider,
		model: entry.id,
		label: `${config.displayName ?? provider} · ${entry.id}`
	}]));
}
//#endregion
//#region src/sub-tune.ts
/**
* Child-model defaults for Agent presets + seamless two-way sync with DSH 0.3.0's
* native `subagent-model-selection-settings` (`defaultModel`).
*
* In DSH 0.3.0+, `subagent-model-selection-settings.defaultModel` natively owns
* the default child `{ provider, model }` route without rewriting preset YAML.
* Writing `provider`/`model` into `tool-subagent.agentOptions` would shadow that
* native setting, so when the native namespace is served we:
*  1. sync `subProvider`/`subModel` directly to/from `subagent-model-selection-settings.defaultModel`;
*  2. strip any legacy `provider`/`model` previously written to presets by this plugin;
*  3. only write `reasoningEffort` into `tool-subagent.agentOptions` (the effort
*     default DSH 0.3.0 native settings does not yet expose, which coexists cleanly
*     with `defaultModel`).
*/
const SUBAGENT_MODEL_SELECTION_NS = "subagent-model-selection-settings";
/** Whether the running DSH host exposes native subagent default-model settings (0.3.0+). */
function hasNativeSubagentModelSelection(ctx) {
	return readSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS) !== void 0;
}
/** Read the native `subagent-model-selection-settings.defaultModel`, or undefined if absent/inherit. */
function readNativeSubagentDefaultModel(ctx) {
	const route = readSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS)?.defaultModel;
	if (typeof route !== "object" || route === null || Array.isArray(route)) return void 0;
	const provider = route.provider;
	const model = route.model;
	if (typeof provider !== "string" || typeof model !== "string" || provider.trim() === "" || model.trim() === "") return void 0;
	return {
		provider: provider.trim(),
		model: model.trim()
	};
}
/** Write (or unset) DSH 0.3.0's native `subagent-model-selection-settings.defaultModel`. */
async function syncNativeSubagentDefaultModel(ctx, route) {
	if (!hasNativeSubagentModelSelection(ctx)) return false;
	const current = readNativeSubagentDefaultModel(ctx);
	if (current?.provider === route?.provider && current?.model === route?.model) return false;
	const rev = settingsRevision(ctx, SUBAGENT_MODEL_SELECTION_NS);
	if (route === void 0) await mutateSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS, [{
		op: "unset",
		path: ["defaultModel"]
	}], rev);
	else await mutateSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS, [{
		op: "set",
		path: ["defaultModel"],
		value: route
	}], rev);
	return true;
}
function childModelDefaults(value, nativeModelSelection = false) {
	if (!value.uiOptimize) return {};
	const provider = value.subProvider.trim(), model = value.subModel.trim(), effort = value.subEffort.trim();
	return {
		...!nativeModelSelection && provider && model ? {
			provider,
			model
		} : {},
		...effort ? { reasoningEffort: effort } : {}
	};
}
/** Restore only fields still owned by our last write; retain unrelated and user-edited options. */
function tunePresetPlugins(plugins, defaults, ledger, prefix) {
	return plugins.map((input, index) => {
		if (typeof input !== "object" || input === null) return input;
		const row = input;
		const key = `${prefix}/${String(row.id ?? index)}`;
		if (row.group === true && Array.isArray(row.config)) return {
			...row,
			config: tunePresetPlugins(row.config, defaults, ledger, key)
		};
		if (row.name !== "@deepseek-ai/dsh-tool-subagent" || typeof row.config !== "object" || row.config === null) return row;
		const config = row.config;
		if (config.provider !== "spawn") return row;
		const options = { ...config.agentOptions };
		const previous = ledger[key];
		if (previous) for (const [field, value] of Object.entries(previous.applied)) {
			if (!isDeepStrictEqual(options[field], value)) continue;
			if (Object.hasOwn(previous.before, field)) options[field] = previous.before[field];
			else delete options[field];
		}
		const before = { ...options };
		Object.assign(options, defaults);
		if (Object.keys(defaults).length) ledger[key] = {
			before,
			applied: { ...defaults }
		};
		else delete ledger[key];
		const next = { ...config };
		if (Object.keys(options).length) next.agentOptions = options;
		else delete next.agentOptions;
		return {
			...row,
			config: next
		};
	});
}
function installSubTune(ctx, scope) {
	const fiber = ctx.inject(["configEditor"], (child) => {
		let stopped = false;
		let last = "";
		let chain = Promise.resolve();
		const path = join(profileDir(), "ypuddin-sub-tune.json");
		const apply = async (defaults) => {
			await ctx[Context.root].loader.await();
			if (stopped) return;
			let ledger = {};
			try {
				ledger = JSON.parse(await readFile(path, "utf8"));
			} catch (error) {
				if (error.code !== "ENOENT") throw error;
			}
			for (const entry of child.configEditor.entries()) {
				if (stopped) break;
				if (entry.options.name !== "@deepseek-ai/dsh-agent-preset") continue;
				const config = entry.options.config;
				if (!Array.isArray(config?.plugins)) continue;
				const nextLedger = structuredClone(ledger);
				const plugins = tunePresetPlugins(config.plugins, defaults, nextLedger, entry.options.id);
				if (isDeepStrictEqual(config.plugins, plugins)) continue;
				const persist = async (value) => {
					await writeFile(`${path}.tmp`, JSON.stringify(value, null, 2), { mode: 384 });
					await rename(`${path}.tmp`, path);
				};
				await persist({
					...ledger,
					...nextLedger
				});
				try {
					await child.configEditor.edit(entry, (current) => ({
						...current,
						plugins: tunePresetPlugins(current.plugins, defaults, structuredClone(ledger), entry.options.id)
					}));
				} catch (error) {
					await persist(ledger);
					throw error;
				}
				await persist(nextLedger);
				ledger = nextLedger;
			}
		};
		child.effect(() => {
			let migratedLegacyRoute = false;
			const sync = () => {
				const current = scope.get();
				const nativeSelection = hasNativeSubagentModelSelection(ctx);
				if (nativeSelection && !migratedLegacyRoute) {
					migratedLegacyRoute = true;
					const legacyProvider = current.subProvider.trim();
					const legacyModel = current.subModel.trim();
					if (current.uiOptimize && legacyProvider && legacyModel && readNativeSubagentDefaultModel(ctx) === void 0) chain = chain.then(async () => {
						if (stopped) return;
						await syncNativeSubagentDefaultModel(ctx, {
							provider: legacyProvider,
							model: legacyModel
						});
						await scope.update({
							subProvider: "",
							subModel: ""
						});
					}).catch((error) => {
						console.warn("[ypuddin-dsh-tools] 迁移子代理默认模型到原生设置失败:", error);
					});
				}
				const defaults = childModelDefaults(current, nativeSelection);
				const signature = JSON.stringify(defaults);
				if (signature === last) return;
				last = signature;
				chain = chain.then(() => afterConfigChange(() => apply(defaults), ctx)).catch((error) => {
					last = "";
					console.warn("[ypuddin-dsh-tools] 子代理调优失败:", error);
				});
			};
			const off = scope.watch(sync);
			sync();
			return async () => {
				stopped = true;
				off();
				await chain;
			};
		});
	});
	return () => {
		fiber.dispose();
	};
}
//#endregion
//#region src/config-route.ts
/**
* The plugin's own web route (`/ypuddin/settings`, GET/PUT) — the browser half
* reads and writes the toolbox settings section through it, because DSH's API
* gateway serves only a hardcoded namespace allowlist and never reaches a
* plugin-registered namespace.
*
* The reverse proxy deliberately does NOT rewrite `Host` for this path, so the
* handler sees the real authority and classifies the request into a trust tier:
* a loopback `Host` is the physical machine (`local`, may write any field); one
* of this machine's own LAN names is an allowlisted remote client that reached
* the route through the proxy (`remote`, may write every feature except the
* remote-access controls); anything else is a DNS-rebinding attempt (`deny`).
*
* @module @ypuddin-neko/ypuddin-dsh-tools/config-route
*/
/** Read one request body up to the config-route cap; over-cap rejects. */
function readBody$1(req, maxBytes) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		req.on("data", (chunk) => {
			total += chunk.length;
			if (total > maxBytes) {
				reject(/* @__PURE__ */ new Error("body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			resolve(Buffer.concat(chunks).toString("utf8"));
		});
		req.on("error", reject);
	});
}
/** Browser confused-deputy fence: no explicit cross-site marker, and a same-authority Origin when one is attached. */
function passesBrowserFence(req, hostUrl) {
	if (req.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = req.headers.origin;
	if (typeof origin !== "string") return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}
function hasValidProxySecret(headers) {
	const actual = headers[PROXY_SECRET_HEADER];
	if (typeof actual !== "string" || actual.length !== PROXY_INTERNAL_SECRET.length) return false;
	return timingSafeEqual(Buffer.from(actual, "utf8"), Buffer.from(PROXY_INTERNAL_SECRET, "utf8"));
}
/**
* Classify a config-route request. For requests forwarded by our in-process
* reverse proxy, read the authenticated original authority and remote-peer
* marker so upstream route auth still sees a loopback Host + cookie while
* remote LAN clients stay locked to the `remote` tier (cannot modify remote
* access port/allowlist/toggle). Anything outside loopback or this machine's
* own LAN names is `deny`.
* @param req - the incoming request.
* @param ownHostnames - this machine's own authority names (loopback aside).
* @returns the request's trust tier.
*/
function classifyConfigRequest(req, ownHostnames) {
	const wireHost = req.headers.host;
	if (typeof wireHost !== "string") return "deny";
	let wireHostUrl;
	try {
		wireHostUrl = new URL(`http://${wireHost}`);
	} catch {
		return "deny";
	}
	if (!passesBrowserFence(req, wireHostUrl)) return "deny";
	const fromProxy = hasValidProxySecret(req.headers);
	let effectiveUrl = wireHostUrl;
	if (fromProxy && typeof req.headers["x-ypuddin-proxy-host"] === "string") try {
		effectiveUrl = new URL(`http://${req.headers[PROXY_ORIG_HOST_HEADER]}`);
	} catch {
		return "deny";
	}
	const bare = bareHostname(effectiveUrl.hostname).toLowerCase();
	const isLocalHost = isLoopbackHostname(bare);
	const isOwnHost = ownHostnames.has(bare);
	if (!isLocalHost && !isOwnHost) return "deny";
	if (fromProxy && req.headers["x-ypuddin-proxy-remote"] === "1") return "remote";
	return isLocalHost ? "local" : "remote";
}
/**
* Narrow a parsed PUT body to a partial settings patch; unknown keys or wrong
* types reject. Retired settings and host-owned recovery records are not
* writable from the browser.
*/
function parseSettingsPatch(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("body must be a JSON object");
	const patch = {};
	const isStringArray = (v) => Array.isArray(v) && v.every((item) => typeof item === "string");
	for (const [key, value] of Object.entries(raw)) if (key === "enabled" && typeof value === "boolean") patch.enabled = value;
	else if (key === "port" && typeof value === "number") patch.port = value;
	else if (key === "allowedClientIps" && isStringArray(value)) patch.allowedClientIps = value;
	else if (key === "sandboxEscalationFix" && typeof value === "boolean") patch.sandboxEscalationFix = value;
	else if (key === "uiOptimize" && typeof value === "boolean") patch.uiOptimize = value;
	else if (key === "optRailAnim" && typeof value === "boolean") patch.optRailAnim = value;
	else if (key === "optStickBottom" && typeof value === "boolean") patch.optStickBottom = value;
	else if (key === "optPasteFile" && typeof value === "boolean") patch.optPasteFile = value;
	else if (key === "optArchiveDelete" && typeof value === "boolean") patch.optArchiveDelete = value;
	else if (key === "pasteFileChars" && typeof value === "number") patch.pasteFileChars = value;
	else if (key === "litePresetEnabled" && typeof value === "boolean") patch.litePresetEnabled = value;
	else if (key === "optNoAutoOpen" && typeof value === "boolean") patch.optNoAutoOpen = value;
	else if (key === "optWorkspaceGuidance" && typeof value === "boolean") patch.optWorkspaceGuidance = value;
	else if (key === "optRenderCompare" && typeof value === "boolean") patch.optRenderCompare = value;
	else if (key === "optThinkEffort" && typeof value === "boolean") patch.optThinkEffort = value;
	else if (key === "imageMaxMb" && typeof value === "number") patch.imageMaxMb = value;
	else if (key === "llmIdleTimeoutSec" && typeof value === "number") patch.llmIdleTimeoutSec = value;
	else if (key === "modelProbe" && typeof value === "boolean") patch.modelProbe = value;
	else if (key === "subProvider" && typeof value === "string") patch.subProvider = value;
	else if (key === "subModel" && typeof value === "string") patch.subModel = value;
	else if (key === "subEffort" && (value === "" || value === "off" || value === "minimal" || value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max")) patch.subEffort = value;
	else if (key === "pluginsEnabled" && typeof value === "boolean") patch.pluginsEnabled = value;
	else if (key === "mcpEnabled" && typeof value === "boolean") patch.mcpEnabled = value;
	else if (key === "skillsEnabled" && typeof value === "boolean") patch.skillsEnabled = value;
	else if (key === "gitEnabled" && typeof value === "boolean") patch.gitEnabled = value;
	else if (key === "workbenchEnabled" && typeof value === "boolean") patch.workbenchEnabled = value;
	else if (key === "activityEnabled" && typeof value === "boolean") patch.activityEnabled = value;
	else if (key === "workbenchWebMode" && (value === "proxy" || value === "direct" || value === "unlock")) patch.workbenchWebMode = value;
	else if (key === "workbenchTermFontSize" && typeof value === "number") patch.workbenchTermFontSize = value;
	else if (key === "browserExecutable" && typeof value === "string") patch.browserExecutable = value;
	else if (key === "agentBrowserEnabled" && typeof value === "boolean") patch.agentBrowserEnabled = value;
	else if (key === "agentBrowserPip" && typeof value === "boolean") patch.agentBrowserPip = value;
	else if (key === "bingSearchEnabled" && typeof value === "boolean") patch.bingSearchEnabled = value;
	else if (key === "petEnabled" && typeof value === "boolean") patch.petEnabled = value;
	else if (key === "petSize" && typeof value === "number") patch.petSize = value;
	else if (key === "petOpacity" && typeof value === "number") patch.petOpacity = value;
	else if (key === "petShowBadge" && typeof value === "boolean") patch.petShowBadge = value;
	else if (key === "petGaze" && typeof value === "boolean") patch.petGaze = value;
	else if (key === "petBlink" && typeof value === "boolean") patch.petBlink = value;
	else if (key === "petWag" && typeof value === "boolean") patch.petWag = value;
	else if (key === "themeEnabled" && typeof value === "boolean") patch.themeEnabled = value;
	else if (key === "themeActive" && typeof value === "string") patch.themeActive = value;
	else if (key === "themePixelFont" && typeof value === "boolean") patch.themePixelFont = value;
	else if (key === "themeCursor" && typeof value === "boolean") patch.themeCursor = value;
	else if (key === "memoryEnabled" && typeof value === "boolean") patch.memoryEnabled = value;
	else if (key === "mem0Url" && typeof value === "string") patch.mem0Url = value;
	else if (key === "mem0ApiKey" && typeof value === "string") patch.mem0ApiKey = value;
	else if (key === "memoryUserId" && typeof value === "string") patch.memoryUserId = value;
	else if (key === "memoryAgentId" && typeof value === "string") patch.memoryAgentId = value;
	else if (key === "memoryToolEnabled" && typeof value === "boolean") patch.memoryToolEnabled = value;
	else if (key === "memoryAutoRecall" && typeof value === "boolean") patch.memoryAutoRecall = value;
	else if (key === "memoryAutoCapture" && typeof value === "boolean") patch.memoryAutoCapture = value;
	else if (key === "memoryRecallLimit" && typeof value === "number") patch.memoryRecallLimit = value;
	else throw new Error(`unexpected field ${JSON.stringify(key)}`);
	if (patch.mem0ApiKey === "__yp_mem0_key_set__") delete patch.mem0ApiKey;
	return patch;
}
/**
* Placeholder the config route returns instead of the stored mem0 API key: the
* key is used host-side only and never travels to the browser. The settings
* page shows "已配置" and sends this same value back on an untouched save,
* which the parser drops (= keep the stored key).
*/
const MEM0_KEY_MASK = "__yp_mem0_key_set__";
/**
* Serve GET (read) and PUT (merge-patch) of the settings section and configured model catalog. The physical machine (`local`) may write any field; an
* allowlisted remote client (`remote`) may read everything and write every
* feature EXCEPT the remote-access controls (端口/白名单/开关), which stay a
* decision made from the machine. A foreign/rebinding request is refused.
*/
async function handleConfigRoute(ctx, req, res, scope) {
	const respond = (status, body) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	};
	const tier = classifyConfigRequest(req, sampleOwnHostnames());
	const ok = () => {
		const { visionEnabled: _enabled, visionGlobalModel: _fallback, visionModels: _models, visionManaged: _managed, ...value } = scope.get();
		const nativeSub = hasNativeSubagentModelSelection(ctx);
		const nativeRoute = nativeSub ? readNativeSubagentDefaultModel(ctx) : void 0;
		const masked = {
			...value,
			...nativeSub ? {
				subProvider: nativeRoute?.provider ?? "",
				subModel: nativeRoute?.model ?? ""
			} : {},
			...value.mem0ApiKey.length > 0 ? { mem0ApiKey: MEM0_KEY_MASK } : {},
			memoryLlmApiKey: value.memoryLlmApiKey.length > 0 ? MEM0_KEY_MASK : "",
			memoryEmbApiKey: value.memoryEmbApiKey.length > 0 ? MEM0_KEY_MASK : ""
		};
		respond(200, {
			value: masked,
			version: PLUGIN_VERSION,
			modelCatalog: listConfiguredModels(ctx),
			scope: tier
		});
	};
	if (tier === "deny") {
		respond(403, { error: "forbidden" });
		return;
	}
	if (req.method === "GET") {
		ok();
		return;
	}
	if (req.method !== "PUT") {
		res.writeHead(405, { allow: "GET, PUT" });
		res.end();
		return;
	}
	try {
		const patch = parseSettingsPatch(JSON.parse(await readBody$1(req, MAX_CONFIG_BODY_BYTES)));
		if (tier === "remote" && Object.keys(patch).some((key) => REMOTE_ACCESS_FIELDS.has(key))) {
			respond(403, { error: "「远程访问」的端口 / 白名单 / 开关只能在运行 DSH 的那台电脑上修改。" });
			return;
		}
		validateToolsSettings({
			...scope.get(),
			...patch
		});
		if (hasNativeSubagentModelSelection(ctx) && (patch.subProvider !== void 0 || patch.subModel !== void 0)) {
			const current = readNativeSubagentDefaultModel(ctx);
			const nextProvider = (patch.subProvider ?? current?.provider ?? "").trim();
			const nextModel = (patch.subModel ?? current?.model ?? "").trim();
			await syncNativeSubagentDefaultModel(ctx, nextProvider.length > 0 && nextModel.length > 0 ? {
				provider: nextProvider,
				model: nextModel
			} : void 0);
			delete patch.subProvider;
			delete patch.subModel;
		}
		if (Object.keys(patch).length > 0) await scope.update(patch);
	} catch (err) {
		respond(400, { error: err instanceof Error ? err.message : String(err) });
		return;
	}
	ok();
}
/**
* Register the loopback config route serving the toolbox settings section.
* Mounted inside an `ctx.effect`, whose disposer this returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope the route reads and writes.
* @returns the route registration disposer.
*/
function installConfigRoute(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: CONFIG_ROUTE_PATH,
		handler: (req, res) => handleConfigRoute(ctx, req, res, scope)
	});
}
//#endregion
//#region src/manage-shared.ts
/**
* Shared host plumbing for the three management features — 插件管理
* (`./plugins.ts`), MCP 管理 (`./mcp.ts`), and Skills 管理 (`./skills.ts`): the
* profile paths, the patch-document reader, the request-body reader, the
* trust-tier gate, and a JSON responder. Each feature mounts its own
* loopback-pinned route and reuses these.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/manage-shared
*/
let patchQueue = Promise.resolve();
const PATCH_LOCK_WAIT_MS = 1e4;
/**
* Serialize profile patch mutations: in-process first, then under the same
* cross-process writer lock as the native config editor
* (`<profile>/package.json.lock`), so a read-modify-write here cannot
* interleave with a native settings save and drop its rows. Not reentrant:
* call {@link writePatch} only inside one of these sections.
*/
function withPatchLock(operation) {
	const run = patchQueue.then(() => withFileLock(join(profileDir(), "package.json"), operation, { waitMs: PATCH_LOCK_WAIT_MS }));
	patchQueue = run.then(() => void 0, () => void 0);
	return run;
}
/** Replace the watched patch atomically with the native 0600 mode; HMR never sees a truncated document. */
async function writePatch(text) {
	await writeFileAtomic(patchPath(), text, { mode: 384 });
}
/** Plugin package root directory (one level above `lib/index.mjs` or `src/manage-shared.ts`). */
const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));
let activeProfileDir;
let activePatchPath;
/** Bind the active DSH profile directory from `ctx.profileContext` (supports web, desktop, and custom profiles). */
function setActiveProfile(profile) {
	activeProfileDir = typeof profile?.dir === "string" && profile.dir.length > 0 ? profile.dir : void 0;
	activePatchPath = typeof profile?.patchPath === "string" && profile.patchPath.length > 0 ? profile.patchPath : void 0;
}
/** The active profile directory (where the patch file and plugin deps live). */
function profileDir() {
	if (activeProfileDir !== void 0) return activeProfileDir;
	const env = process.env.DSH_HOME;
	const home = env !== void 0 && env.length > 0 ? env : join(homedir(), ".dsh");
	return join(home, "profiles", "web");
}
/** Absolute path of this profile's user patch layer (the HMR-watched file). */
function patchPath() {
	return activePatchPath ?? join(profileDir(), "cordis.patch.yml");
}
/** Parse the patch file into a `yaml` Document whose root is a sequence (created empty when absent/blank). */
async function readPatch() {
	let text = "[]\n";
	try {
		const raw = await readFile(patchPath(), "utf8");
		if (raw.trim().length > 0) text = raw;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	const doc = parseDocument(text);
	if (doc.errors.length > 0) throw new Error("cordis.patch.yml 解析失败，已停止写入");
	if (!isSeq(doc.contents)) throw new Error("cordis.patch.yml 的根不是列表，已停止写入");
	return doc;
}
/** Maintain a marked override without consuming user-authored config rows. */
function setOwnedConfigOverride(doc, id, owner, override, legacy, defaults = {}) {
	const seq = doc.contents;
	if (!isSeq(seq)) throw new Error("cordis.patch.yml 的根不是列表");
	const rows = doc.toJS();
	const owned = rows.map((row, i) => {
		const node = seq.items[i];
		return row?.id === id && (isMap(node) && node.commentBefore?.includes(owner) === true || legacy(row));
	});
	const inherited = { ...defaults };
	rows.forEach((row, i) => {
		if (!owned[i] && row?.id === id && typeof row.config === "object" && row.config !== null) Object.assign(inherited, row.config);
	});
	const desired = override === void 0 ? void 0 : {
		id,
		config: {
			...inherited,
			...override
		}
	};
	const mine = rows.filter((_, i) => owned[i]);
	if (desired === void 0 && mine.length === 0) return false;
	if (desired !== void 0 && mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(desired)) return false;
	for (let i = rows.length - 1; i >= 0; i--) if (owned[i]) doc.deleteIn([i]);
	if (desired !== void 0) {
		const node = doc.createNode(desired);
		if (isMap(node)) node.commentBefore = ` ${owner}`;
		seq.add(node);
	}
	return true;
}
/** Largest management PUT body: skill content can be sizeable, unlike a settings patch. */
const MAX_MANAGE_BODY_BYTES = 524288;
/** Read one request body up to the cap; over-cap rejects. */
function readBody(req, maxBytes) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		req.on("data", (chunk) => {
			total += chunk.length;
			if (total > maxBytes) {
				reject(/* @__PURE__ */ new Error("body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			resolve(Buffer.concat(chunks).toString("utf8"));
		});
		req.on("error", reject);
	});
}
/** Whether a management request is a foreign/rebinding one that must be refused (same gate as the config route). */
function denied(req) {
	return classifyConfigRequest(req, sampleOwnHostnames()) === "deny";
}
/** Write a JSON response with a status code. */
function respondJson(res, status, body) {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}
//#endregion
//#region src/memory.ts
/** Web route the settings page manages the memory feature through. */
const MEMORY_ROUTE_PATH = "/ypuddin/memory";
/**
* Validate the memory fields of a settings write; a malformed server URL or a
* scope id that would trip mem0's key escaping is refused at the write.
*/
function validateMemorySettings(value) {
	if (value.mem0Url !== "") {
		let parsed;
		try {
			parsed = new URL(value.mem0Url);
		} catch {
			throw new Error(`mem0Url ${JSON.stringify(value.mem0Url)} 不是合法网址(形如 http://192.168.1.10:8888)`);
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("mem0Url 必须是 http(s) 地址");
	}
	for (const [field, id] of [["memoryUserId", value.memoryUserId], ["memoryAgentId", value.memoryAgentId]]) if (id.length > 120 || /[\s%&=]/.test(id)) throw new Error(`${field} 只能是不含空白和 % & = 的短标识(mem0 对这些字符做转义,易生成歧义键)`);
}
function targetOf(slice) {
	return {
		url: slice.mem0Url.replace(/\/+$/, ""),
		key: slice.mem0ApiKey
	};
}
/**
* One mem0 REST call. API keys ride the `X-API-Key` header — mem0's Bearer
* slot is JWT-only (server/auth.py), a Bearer'd API key 401s.
* @returns the parsed JSON body.
*/
async function mem0Request(target, method, path, body, timeoutMs = 3e4) {
	if (target.url.length === 0) throw new Error("尚未配置 mem0 服务器地址(记忆设置 → 服务器)");
	const headers = { "content-type": "application/json" };
	if (target.key.length > 0) headers["x-api-key"] = target.key;
	let res;
	try {
		res = await fetch(`${target.url}${path}`, {
			method,
			headers,
			...body === void 0 ? {} : { body: JSON.stringify(body) },
			signal: AbortSignal.timeout(timeoutMs)
		});
	} catch (err) {
		const reason = err instanceof Error && err.name === "TimeoutError" ? "超时" : String(err instanceof Error ? err.message : err);
		throw new Error(`mem0 服务器无法访问(${reason})`);
	}
	const text = await res.text();
	let parsed = void 0;
	try {
		parsed = text.length > 0 ? JSON.parse(text) : void 0;
	} catch {}
	if (!res.ok) {
		const detail = typeof parsed === "object" && parsed !== null && "detail" in parsed ? parsed.detail : void 0;
		const message = typeof detail === "string" ? detail : text.slice(0, 300);
		if (res.status === 401 || res.status === 403) throw new Error(`mem0 认证失败(${String(res.status)}):${message} — 检查 API key(需要 .env 里的 ADMIN_API_KEY)`);
		throw new Error(`mem0 返回 ${String(res.status)}:${message}`);
	}
	return parsed;
}
/** Normalize the `{results: [...]}` / bare-array duality mem0 endpoints have. */
function itemsOf(payload) {
	const rows = Array.isArray(payload) ? payload : typeof payload === "object" && payload !== null && Array.isArray(payload.results) ? payload.results : [];
	const out = [];
	for (const row of rows) {
		if (typeof row !== "object" || row === null) continue;
		const r = row;
		const memory = typeof r.memory === "string" ? r.memory : typeof r.data === "string" ? r.data : "";
		if (memory.length === 0) continue;
		out.push({
			id: typeof r.id === "string" ? r.id : "",
			memory,
			...typeof r.score === "number" ? { score: r.score } : {},
			...typeof r.created_at === "string" ? { createdAt: r.created_at } : {},
			...typeof r.agent_id === "string" ? { agentId: r.agent_id } : {}
		});
	}
	return out;
}
async function openaiCompatRequest(baseUrl, apiKey, path, body, timeoutMs = 2e4) {
	let parsedUrl;
	try {
		parsedUrl = new URL(baseUrl);
	} catch {
		throw new Error(`base_url ${JSON.stringify(baseUrl)} 不是合法网址`);
	}
	if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") throw new Error("base_url 必须是 http(s) 地址");
	const headers = { "content-type": "application/json" };
	if (apiKey.length > 0) headers.authorization = `Bearer ${apiKey}`;
	let res;
	try {
		res = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, {
			method: body === void 0 ? "GET" : "POST",
			headers,
			...body === void 0 ? {} : { body: JSON.stringify(body) },
			signal: AbortSignal.timeout(timeoutMs)
		});
	} catch (err) {
		const reason = err instanceof Error && err.name === "TimeoutError" ? "超时" : String(err instanceof Error ? err.message : err);
		throw new Error(`端点无法访问(${reason})`);
	}
	const text = await res.text();
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = void 0;
	}
	if (!res.ok) {
		const detail = typeof parsed === "object" && parsed !== null && "error" in parsed ? JSON.stringify(parsed.error).slice(0, 200) : text.slice(0, 200);
		throw new Error(`端点返回 ${String(res.status)}:${detail}`);
	}
	return parsed;
}
/** List the endpoint's models (`GET /models`), tolerant of shape variants. */
async function listEndpointModels(baseUrl, apiKey) {
	const payload = await openaiCompatRequest(baseUrl, apiKey, "/models");
	return (Array.isArray(payload) ? payload : payload.data ?? []).map((row) => typeof row === "object" && row !== null && typeof row.id === "string" ? row.id : "").filter((id) => id.length > 0).sort((a, b) => a.localeCompare(b));
}
/** One tiny chat completion — proves base_url + key + model actually answer. */
async function testLlmEndpoint(baseUrl, apiKey, model) {
	const started = Date.now();
	const content = (await openaiCompatRequest(baseUrl, apiKey, "/chat/completions", {
		model,
		messages: [{
			role: "user",
			content: "请只回复两个字:可用"
		}],
		max_tokens: 16,
		temperature: 0
	}, 3e4)).choices?.[0]?.message?.content;
	return {
		reply: (typeof content === "string" ? content : "").trim().slice(0, 60),
		ms: Date.now() - started
	};
}
/**
* One embedding call — proves the endpoint works and reports the dimension it
* ACTUALLY returns. `requested` mirrors what mem0 will do: it forwards the
* configured `embedding_dims` as the OpenAI `dimensions` parameter, which
* matryoshka models (Qwen3-Embedding, text-embedding-3-*) honor by truncating.
* A backend that ignores or rejects the parameter is the case worth catching
* here — configuring a width the model never returns is the collection
* dimension-mismatch bug in slow motion.
*/
async function testEmbEndpoint(baseUrl, apiKey, model, requested) {
	const started = Date.now();
	const body = {
		model,
		input: "记忆功能维度探测"
	};
	if (requested !== void 0) body.dimensions = requested;
	let payload;
	try {
		payload = await openaiCompatRequest(baseUrl, apiKey, "/embeddings", body, 3e4);
	} catch (err) {
		if (requested === void 0) throw err;
		const vector = (await openaiCompatRequest(baseUrl, apiKey, "/embeddings", {
			model,
			input: "记忆功能维度探测"
		}, 3e4)).data?.[0]?.embedding;
		if (!Array.isArray(vector) || vector.length === 0) throw new Error("端点没有返回向量(响应缺 data[0].embedding)");
		return {
			dims: vector.length,
			ms: Date.now() - started,
			requested,
			honored: false,
			note: `端点不接受 dimensions 参数,只能用原生 ${String(vector.length)} 维`
		};
	}
	const embedding = payload.data?.[0]?.embedding;
	if (!Array.isArray(embedding) || embedding.length === 0) throw new Error("端点没有返回向量(响应缺 data[0].embedding)");
	const dims = embedding.length;
	if (requested === void 0) return {
		dims,
		ms: Date.now() - started
	};
	const honored = dims === requested;
	return {
		dims,
		ms: Date.now() - started,
		requested,
		honored,
		...honored ? {} : { note: `端点忽略了 dimensions=${String(requested)},实际返回 ${String(dims)} 维` }
	};
}
/** Store one turn of content; mem0's LLM extracts the durable facts (slow call). */
async function mem0Add(slice, content, opts) {
	const body = {
		messages: [{
			role: "user",
			content
		}],
		user_id: slice.memoryUserId,
		agent_id: slice.memoryAgentId,
		...opts?.runId !== void 0 ? { run_id: opts.runId } : {}
	};
	return itemsOf(await mem0Request(targetOf(slice), "POST", "/memories", body, 9e4));
}
/** Semantic recall over the user's memories (all agents' — that is the point). */
async function mem0Search(slice, query, topK) {
	const body = {
		query,
		filters: { user_id: slice.memoryUserId },
		top_k: topK
	};
	return itemsOf(await mem0Request(targetOf(slice), "POST", "/search", body, 3e4)).slice(0, topK);
}
/** List the user's stored memories (newest lists first where the server sorts). */
async function mem0List(slice) {
	const query = `user_id=${encodeURIComponent(slice.memoryUserId)}`;
	return itemsOf(await mem0Request(targetOf(slice), "GET", `/memories?${query}`));
}
/** The api_key inside one `/configure` model block, when a real one was sent. */
function sentKeyOf(config, block) {
	if (typeof config !== "object" || config === null) return void 0;
	const section = config[block];
	if (typeof section !== "object" || section === null) return void 0;
	const inner = section.config;
	if (typeof inner !== "object" || inner === null) return void 0;
	const key = inner.api_key;
	return typeof key === "string" && key.length > 0 && key !== "[redacted]" ? key : void 0;
}
/** The probe key: the form's value when typed, else the host-side stash. */
function probeKey(b, slice) {
	const typed = typeof b.apiKey === "string" ? b.apiKey : "";
	if (typed.length > 0) return typed;
	if (b.kind === "llm") return slice.memoryLlmApiKey;
	if (b.kind === "emb") return slice.memoryEmbApiKey;
	return "";
}
async function handleMemoryRoute(req, res, scope) {
	const slice = scope.get();
	if (slice.memoryEnabled !== true) {
		respondJson(res, 404, { error: "memory disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	if (req.method !== "PUT") {
		res.writeHead(405, { allow: "PUT" });
		res.end();
		return;
	}
	const target = targetOf(slice);
	try {
		const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES));
		switch (b.op) {
			case "status": {
				let reachable = false;
				let authed = false;
				let error = "";
				try {
					await mem0Request({
						...target,
						key: ""
					}, "GET", "/auth/setup-status", void 0, 8e3);
					reachable = true;
					await mem0Request(target, "GET", "/configure", void 0, 8e3);
					authed = true;
				} catch (err) {
					error = err instanceof Error ? err.message : String(err);
				}
				respondJson(res, 200, {
					reachable,
					authed,
					error
				});
				return;
			}
			case "getConfig":
				respondJson(res, 200, { config: await mem0Request(target, "GET", "/configure") });
				return;
			case "setConfig": {
				if (typeof b.config !== "object" || b.config === null) {
					respondJson(res, 400, { error: "config 必须是对象" });
					return;
				}
				await mem0Request(target, "POST", "/configure", b.config, 6e4);
				const llmKey = sentKeyOf(b.config, "llm");
				const embKey = sentKeyOf(b.config, "embedder");
				if (llmKey !== void 0 || embKey !== void 0) await scope.update({
					...llmKey !== void 0 ? { memoryLlmApiKey: llmKey } : {},
					...embKey !== void 0 ? { memoryEmbApiKey: embKey } : {}
				});
				respondJson(res, 200, { ok: true });
				return;
			}
			case "providers":
				respondJson(res, 200, { providers: await mem0Request(target, "GET", "/configure/providers") });
				return;
			case "test": {
				const added = await mem0Add(slice, typeof b.content === "string" && b.content.trim().length > 0 ? b.content : "我平时用 pnpm 管依赖,代码注释习惯写中文,提交信息喜欢「症状→根因→修法」的结构。");
				await new Promise((resolve) => {
					setTimeout(resolve, 1500);
				});
				respondJson(res, 200, {
					added,
					hits: await mem0Search(slice, "这位用户有什么使用习惯和偏好?", 5)
				});
				return;
			}
			case "search": {
				if (typeof b.query !== "string" || b.query.trim().length === 0) {
					respondJson(res, 400, { error: "query 必填" });
					return;
				}
				const topK = typeof b.topK === "number" && b.topK >= 1 && b.topK <= 20 ? Math.round(b.topK) : 8;
				respondJson(res, 200, { items: await mem0Search(slice, b.query, topK) });
				return;
			}
			case "list":
				respondJson(res, 200, { items: await mem0List(slice) });
				return;
			case "add":
				if (typeof b.content !== "string" || b.content.trim().length === 0) {
					respondJson(res, 400, { error: "content 必填" });
					return;
				}
				respondJson(res, 200, { added: await mem0Add(slice, b.content) });
				return;
			case "remove":
				if (typeof b.id !== "string" || b.id.length === 0) {
					respondJson(res, 400, { error: "id 必填" });
					return;
				}
				await mem0Request(target, "DELETE", `/memories/${encodeURIComponent(b.id)}`);
				respondJson(res, 200, { ok: true });
				return;
			case "clear":
				await mem0Request(target, "DELETE", `/memories?${`user_id=${encodeURIComponent(slice.memoryUserId)}&agent_id=${encodeURIComponent(slice.memoryAgentId)}`}`, void 0, 6e4);
				respondJson(res, 200, { ok: true });
				return;
			case "reset":
				await mem0Request(target, "POST", "/reset", {}, 6e4);
				respondJson(res, 200, { ok: true });
				return;
			case "models":
				if (typeof b.baseUrl !== "string" || b.baseUrl.length === 0) {
					respondJson(res, 400, { error: "baseUrl 必填" });
					return;
				}
				respondJson(res, 200, { models: await listEndpointModels(b.baseUrl, probeKey(b, slice)) });
				return;
			case "testLlm":
				if (typeof b.baseUrl !== "string" || b.baseUrl.length === 0) {
					respondJson(res, 400, { error: "baseUrl 必填" });
					return;
				}
				if (typeof b.model !== "string" || b.model.length === 0) {
					respondJson(res, 400, { error: "model 必填" });
					return;
				}
				respondJson(res, 200, await testLlmEndpoint(b.baseUrl, probeKey(b, slice), b.model));
				return;
			case "testEmb": {
				if (typeof b.baseUrl !== "string" || b.baseUrl.length === 0) {
					respondJson(res, 400, { error: "baseUrl 必填" });
					return;
				}
				if (typeof b.model !== "string" || b.model.length === 0) {
					respondJson(res, 400, { error: "model 必填" });
					return;
				}
				const want = typeof b.dims === "number" && b.dims > 0 ? Math.round(b.dims) : void 0;
				respondJson(res, 200, await testEmbEndpoint(b.baseUrl, probeKey(b, slice), b.model, want));
				return;
			}
			default:
				respondJson(res, 400, { error: "unknown op" });
				return;
		}
	} catch (err) {
		respondJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* Register the memory management route. Mounted inside a `ctx.effect`, whose
* disposer this returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (memory slice included).
* @returns the route registration disposer.
*/
function installMemory(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: MEMORY_ROUTE_PATH,
		handler: (req, res) => handleMemoryRoute(req, res, scope)
	});
}
//#endregion
//#region src/settings.ts
/**
* The toolbox settings section: one namespace carrying every feature's fields,
* its schema, and the whole-section validator that composes the per-feature
* validators.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/settings
*/
/** Schema and composition-layer defaults for the toolbox settings section. */
const Config = z.object({
	enabled: z.boolean().default(false).volatile(),
	port: z.natural().min(1).max(65535).default(3081).volatile(),
	allowedClientIps: z.array(z.string()).default([]).volatile(),
	sandboxEscalationFix: z.boolean().default(true).volatile(),
	visionEnabled: z.boolean().default(false).volatile(),
	visionGlobalModel: z.string().default("").volatile(),
	visionModels: z.array(z.string()).default([]).volatile(),
	visionManaged: z.dict(z.union([z.array(z.string()), z.const(null)])).default({}).volatile(),
	uiOptimize: z.boolean().default(false).volatile(),
	optRailAnim: z.boolean().default(true).volatile(),
	optStickBottom: z.boolean().default(true).volatile(),
	optPasteFile: z.boolean().default(true).volatile(),
	optArchiveDelete: z.boolean().default(true).volatile(),
	pasteFileChars: z.number().step(1).min(500).default(4e3).volatile(),
	litePresetEnabled: z.boolean().default(true).volatile(),
	optNoAutoOpen: z.boolean().default(false).volatile(),
	optRenderCompare: z.boolean().default(false).volatile(),
	optWorkspaceGuidance: z.boolean().default(true).volatile(),
	optThinkEffort: z.boolean().default(true).volatile(),
	imageMaxMb: z.natural().min(0).max(200).default(0).volatile(),
	llmIdleTimeoutSec: z.natural().min(0).max(86400).default(0).volatile(),
	llmTimeoutManaged: z.dict(z.object({
		previous: z.union([z.number(), z.const(null)]),
		written: z.number()
	})).default({}).volatile(),
	modelProbe: z.boolean().default(true).volatile(),
	subProvider: z.string().default("").volatile(),
	subModel: z.string().default("").volatile(),
	subEffort: z.union([
		z.const(""),
		z.const("off"),
		z.const("minimal"),
		z.const("low"),
		z.const("medium"),
		z.const("high"),
		z.const("xhigh"),
		z.const("max")
	]).default("").volatile(),
	pluginsEnabled: z.boolean().default(false).volatile(),
	mcpEnabled: z.boolean().default(false).volatile(),
	skillsEnabled: z.boolean().default(false).volatile(),
	gitEnabled: z.boolean().default(false).volatile(),
	workbenchEnabled: z.boolean().default(false).volatile(),
	activityEnabled: z.boolean().default(true).volatile(),
	workbenchWebMode: z.union([
		z.const("proxy"),
		z.const("direct"),
		z.const("unlock")
	]).default("proxy").volatile(),
	workbenchTermFontSize: z.number().min(9).max(22).default(12.5).volatile(),
	browserExecutable: z.string().default("").volatile(),
	agentBrowserEnabled: z.boolean().default(true).volatile(),
	agentBrowserPip: z.boolean().default(true).volatile(),
	bingSearchEnabled: z.boolean().default(false).volatile(),
	petEnabled: z.boolean().default(false).volatile(),
	petSize: z.natural().min(120).max(600).default(320).volatile(),
	petOpacity: z.natural().min(20).max(100).default(100).volatile(),
	petShowBadge: z.boolean().default(true).volatile(),
	petGaze: z.boolean().default(true).volatile(),
	petBlink: z.boolean().default(true).volatile(),
	petWag: z.boolean().default(true).volatile(),
	themeEnabled: z.boolean().default(false).volatile(),
	themeActive: z.string().default("stardew").volatile(),
	themePixelFont: z.boolean().default(true).volatile(),
	themeCursor: z.boolean().default(true).volatile(),
	memoryEnabled: z.boolean().default(false).volatile(),
	mem0Url: z.string().default("").volatile(),
	mem0ApiKey: z.string().role("secret").default("").volatile(),
	memoryUserId: z.string().default("me").volatile(),
	memoryAgentId: z.string().default("dsh").volatile(),
	memoryToolEnabled: z.boolean().default(true).volatile(),
	memoryAutoRecall: z.boolean().default(true).volatile(),
	memoryAutoCapture: z.boolean().default(true).volatile(),
	memoryRecallLimit: z.natural().min(1).max(20).default(6).volatile(),
	memoryLlmApiKey: z.string().role("secret").default("").volatile(),
	memoryEmbApiKey: z.string().role("secret").default("").volatile()
});
/** Whole-section validation: the remote-access and memory fields. */
function validateToolsSettings(value) {
	validateRemoteAccessSettings(value);
	validateMemorySettings(value);
}
//#endregion
//#region src/windows-sandbox-acl.ts
/**
* Windows sandbox ACL auto-repair — merged into 「沙盒升级修复」.
*
* On Windows, DSH's `windows-acl` restricted-token sandbox requires the signed-in
* user to hold effective `WRITE_DAC` and `WRITE_OWNER` on the workspace root
* (secondary drives such as `D:\` / `G:\` inherit `Authenticated Users: Modify`,
* which omits `WRITE_OWNER`, so `SetNamedSecurityInfoW` fails with Win32 5), and
* refuses Low-integrity reads on directories carrying explicit AppContainer
* package allow ACEs (`S-1-15-2-*`).
*
* When a workspace grant fails before spawn (`SANDBOX_PREPARATION_FAILED`) or a
* confined Windows shell command hits a workspace denial, this module runs DSH's
* own bundled `diagnose-windows-sandbox-acl.ps1` script strictly bounded to
* `-AllowRoot <workspaceRoot>` with persistent backups under `<DSH_HOME>` and
* retries the confined operation once only when the script verifies a repair.
* Nothing is ever elevated, widened outside the workspace, or bypassed.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/windows-sandbox-acl
*/
const ACL_DIAGNOSIS_SKILL = "diagnose-windows-sandbox-acl";
const ACL_SCRIPT_REL = join("scripts", "diagnose-windows-sandbox-acl.ps1");
const CORDIS_ORIGINAL$2 = Symbol.for("cordis.original");
/** Bounded runtime budget for `Add-Type` compilation + bounded subtree scan. */
const DEFAULT_TIMEOUT_MS = 9e4;
/** Cooldown after a refused, failed, or no-op run so normal denials never loop. */
const DEFAULT_COOLDOWN_MS = 6e4;
/** Larger buffer so full `REPORT ` output never trips Node's 1 MiB default cap. */
const MAX_OUTPUT_BUFFER = 8388608;
/** Strip Win32 extended-length prefixes (`\\?\` / `\\?\UNC\`) before passing to PowerShell. */
function stripWindowsExtendedPrefix(raw) {
	if (raw.startsWith("\\\\?\\UNC\\") || raw.startsWith("\\\\?\\unc\\")) return `\\\\${raw.slice(8)}`;
	if (raw.startsWith("\\\\?\\")) return raw.slice(4);
	return raw;
}
/** Canonicalize a Windows path for case-insensitive containment and dedup keys. */
function normalizeWindowsPath(raw) {
	const cleaned = stripWindowsExtendedPrefix(raw.trim());
	const resolved = win32.resolve(cleaned);
	const root = win32.parse(resolved).root;
	if (resolved.length <= root.length) return resolved;
	return resolved.replace(/[\\/]+$/u, "");
}
/** True when `target` is equal to or strictly inside `root` under Windows path rules. */
function isWithinWindowsRoot(target, root) {
	if (target.trim().length === 0 || root.trim().length === 0) return false;
	const normRoot = normalizeWindowsPath(root).toLowerCase();
	const normTarget = normalizeWindowsPath(target).toLowerCase();
	if (normTarget === normRoot) return true;
	const prefix = normRoot.endsWith("\\") ? normRoot : `${normRoot}\\`;
	return normTarget.startsWith(prefix);
}
/** Walk `error` and its `.cause` chain (bounded) to inspect wrapped platform failures. */
function errorChain(error) {
	const chain = [];
	let current = error;
	for (let depth = 0; depth < 5 && current !== void 0 && current !== null; depth += 1) if (typeof current === "object") {
		const record = current;
		const code = typeof record.code === "string" ? record.code : void 0;
		const message = typeof record.message === "string" ? record.message : String(current);
		chain.push({
			code,
			message
		});
		current = record.cause;
	} else {
		chain.push({ message: String(current) });
		break;
	}
	return chain;
}
/**
* Identify a Windows ACL workspace-grant preparation failure (`SANDBOX_PREPARATION_FAILED`
* from `dsh-sandbox-local` when `grantWrite(workspaceRoot)` fails). Explicitly excludes
* temp-directory grant failures and `SANDBOX_INVALID_TEMP_ROOT` so we never touch `%TEMP%`.
*/
function isWindowsAclWorkspaceGrantFailure(error) {
	const chain = errorChain(error);
	if (chain.some((entry) => entry.code === "SANDBOX_INVALID_TEMP_ROOT")) return false;
	if (chain.some((entry) => /temp\s+grant\s+materialization/i.test(entry.message))) return false;
	const hasPrepCode = chain.some((entry) => entry.code === "SANDBOX_PREPARATION_FAILED");
	if (chain.some((entry) => /windows-acl\s+workspace\s+grant\s+failed/i.test(entry.message))) return true;
	if (hasPrepCode && chain.some((entry) => /SetNamedSecurityInfoW[\s\S]*grantWrite\(/i.test(entry.message))) return true;
	return false;
}
/** Extract the failing directory from `grantWrite(<path>)` inside a Win32 preparation error. */
function extractGrantWritePath(error) {
	for (const entry of errorChain(error)) {
		const exact = /grantWrite\(([^\r\n]+)\)(?:\.\s+The command did not run|$)/u.exec(entry.message);
		if (exact?.[1] !== void 0 && exact[1].trim().length > 0) return exact[1].trim();
		const fallback = /grantWrite\(([^)\r\n]+)\)/u.exec(entry.message);
		if (fallback?.[1] !== void 0 && fallback[1].trim().length > 0) return fallback[1].trim();
	}
}
/** Parse the final `summary` record from `acl-report-*.jsonl` or stdout `REPORT ` lines. */
function parseAclDiagnosisSummary(text) {
	let summary;
	for (const rawLine of text.split(/\r?\n/u)) {
		const line = rawLine.trim();
		if (line.length === 0) continue;
		const jsonText = line.startsWith("REPORT ") ? line.slice(7) : line;
		if (!jsonText.startsWith("{")) continue;
		let parsed;
		try {
			parsed = JSON.parse(jsonText);
		} catch {
			continue;
		}
		if (typeof parsed !== "object" || parsed === null) continue;
		const record = parsed;
		if (record.kind !== "summary" || typeof record.details !== "object" || record.details === null) continue;
		const details = record.details;
		summary = {
			exitCode: typeof details.exitCode === "number" ? details.exitCode : -1,
			granted: typeof details.granted === "number" ? details.granted : 0,
			fixed: typeof details.fixed === "number" ? details.fixed : 0,
			refused: typeof details.refused === "number" ? details.refused : 0,
			restored: typeof details.restored === "number" ? details.restored : 0,
			nextAction: typeof details.nextAction === "string" ? details.nextAction : "stop",
			...typeof details.rollback === "string" ? { rollback: details.rollback } : {},
			...typeof details.report === "string" ? { report: details.report } : {}
		};
	}
	return summary;
}
/** Mirror DSH's `dsh-pwsh-local` executable probe order so we pick PS 7 first, then PS 5.1. */
function resolveWindowsPowerShell(configured, env = process.env, platform = process.platform, exists = defaultCandidateExists) {
	if (configured !== void 0 && configured.trim().length > 0) return configured.trim();
	if (platform !== "win32") return "pwsh";
	const programFiles = env.ProgramFiles ?? "C:\\Program Files";
	const systemRoot = env.SystemRoot ?? "C:\\Windows";
	const candidates = [win32.join(programFiles, "PowerShell", "7", "pwsh.exe")];
	for (const entry of (env.PATH ?? env.Path ?? "").split(";")) {
		const trimmed = entry.trim().replace(/^"|"$/gu, "");
		if (trimmed.length > 0) candidates.push(win32.join(trimmed, "pwsh.exe"));
	}
	candidates.push(win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
	for (const candidate of candidates) if (exists(candidate)) return candidate;
	return "pwsh";
}
function defaultCandidateExists(candidate) {
	try {
		const stat = lstatSync(candidate);
		return stat.isFile() || stat.isSymbolicLink();
	} catch {
		return false;
	}
}
/** Persistent user-owned recovery directory outside the workspace (never pollutes git repos). */
function backupDirectoryFor(workspaceRoot, dshHome) {
	const envHome = process.env.DSH_HOME;
	const home = dshHome ?? (envHome !== void 0 && envHome.length > 0 ? envHome : join(homedir(), ".dsh"));
	const digest = createHash("sha256").update(normalizeWindowsPath(workspaceRoot).toLowerCase()).digest("hex").slice(0, 12);
	return join(home, "ypuddin-acl-backups", digest);
}
function defaultExecScript(exe, args, options) {
	return new Promise((resolve, reject) => {
		execFile(exe, [...args], {
			encoding: "utf8",
			timeout: options.timeoutMs,
			maxBuffer: MAX_OUTPUT_BUFFER,
			windowsHide: true,
			signal: options.signal
		}, (error, stdout, stderr) => {
			if (error === null) {
				resolve({
					exitCode: 0,
					stdout: String(stdout ?? ""),
					stderr: String(stderr ?? "")
				});
				return;
			}
			const err = error;
			if (options.signal?.aborted === true || err.name === "AbortError") {
				reject(error);
				return;
			}
			if (typeof err.code === "number") {
				resolve({
					exitCode: err.code,
					stdout: String(stdout ?? ""),
					stderr: String(stderr ?? "")
				});
				return;
			}
			if (typeof err.status === "number") {
				resolve({
					exitCode: err.status,
					stdout: String(stdout ?? ""),
					stderr: String(stderr ?? "")
				});
				return;
			}
			reject(error);
		});
	});
}
async function resolveBundledAclScript(ctx, signal) {
	const skills = ctx.get("skills");
	if (typeof skills?.list === "function") try {
		const entry = (await skills.list(signal === void 0 ? {} : { signal })).find((item) => item.name === ACL_DIAGNOSIS_SKILL);
		if (entry?.resourceBase?.kind === "directory" && typeof entry.resourceBase.path === "string") {
			const candidate = join(entry.resourceBase.path, ACL_SCRIPT_REL);
			if (existsSync(candidate)) return candidate;
		}
	} catch {}
	try {
		const resolved = fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/scripts/diagnose-windows-sandbox-acl.ps1"));
		if (!resolved.includes(".asar") && existsSync(resolved)) return resolved;
	} catch {}
}
/**
* Deduplicated, bounded runner around DSH's `diagnose-windows-sandbox-acl.ps1`.
* Serializes concurrent failures for the same path and enforces cooldowns so
* unfixable workspaces or legitimate sandbox denials never loop.
*/
var WindowsSandboxAclRepairer = class {
	ctx;
	platform;
	env;
	dshHome;
	now;
	cooldownMs;
	timeoutMs;
	pathExists;
	resolveScript;
	resolvePwsh;
	execScript;
	inFlight = /* @__PURE__ */ new Map();
	workspaceTail = /* @__PURE__ */ new Map();
	cooldownUntil = /* @__PURE__ */ new Map();
	constructor(ctx, deps = {}) {
		this.ctx = ctx;
		this.platform = deps.platform ?? process.platform;
		this.env = deps.env ?? process.env;
		this.dshHome = deps.dshHome;
		this.now = deps.now ?? (() => Date.now());
		this.cooldownMs = deps.cooldownMs ?? DEFAULT_COOLDOWN_MS;
		this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.pathExists = deps.pathExists ?? defaultCandidateExists;
		this.resolveScript = deps.resolveScript ?? ((signal) => resolveBundledAclScript(ctx, signal));
		this.resolvePwsh = deps.resolvePwsh ?? (() => {
			const shell = ctx.get("shell");
			return resolveWindowsPowerShell(typeof shell?.pwshPath === "string" ? shell.pwshPath : void 0, this.env, this.platform, this.pathExists);
		});
		this.execScript = deps.execScript ?? defaultExecScript;
	}
	get active() {
		return this.platform === "win32";
	}
	keyOf(workspaceRoot, targetPath) {
		return `${normalizeWindowsPath(workspaceRoot).toLowerCase()}\0${normalizeWindowsPath(targetPath).toLowerCase()}`;
	}
	/** Block immediate re-attempts after a post-repair retry still failed. */
	markRetryFailed(workspaceRoot, targetPath = workspaceRoot) {
		this.cooldownUntil.set(this.keyOf(workspaceRoot, targetPath), this.now() + this.cooldownMs);
	}
	clear() {
		this.inFlight.clear();
		this.workspaceTail.clear();
		this.cooldownUntil.clear();
	}
	async repair(request) {
		if (this.platform !== "win32") return {
			repaired: false,
			reason: "non-windows",
			granted: 0,
			fixed: 0
		};
		const workspaceRoot = normalizeWindowsPath(request.workspaceRoot);
		const targetPath = normalizeWindowsPath(request.targetPath ?? workspaceRoot);
		if (!isWithinWindowsRoot(targetPath, workspaceRoot)) return {
			repaired: false,
			reason: "outside-workspace",
			granted: 0,
			fixed: 0
		};
		const key = this.keyOf(workspaceRoot, targetPath);
		const until = this.cooldownUntil.get(key);
		if (until !== void 0 && this.now() < until) return {
			repaired: false,
			reason: "cooldown",
			granted: 0,
			fixed: 0
		};
		const pending = this.inFlight.get(key);
		if (pending !== void 0) return pending;
		const rootKey = workspaceRoot.toLowerCase();
		const task = (this.workspaceTail.get(rootKey) ?? Promise.resolve()).catch(() => void 0).then(() => this.runRepair(workspaceRoot, targetPath, key, request.signal)).finally(() => {
			if (this.inFlight.get(key) === task) this.inFlight.delete(key);
			if (this.workspaceTail.get(rootKey) === task) this.workspaceTail.delete(rootKey);
		});
		this.inFlight.set(key, task);
		this.workspaceTail.set(rootKey, task);
		return task;
	}
	async runRepair(workspaceRoot, targetPath, key, signal) {
		signal?.throwIfAborted();
		const scriptPath = await this.resolveScript(signal);
		if (scriptPath === void 0) {
			this.cooldownUntil.set(key, this.now() + this.cooldownMs);
			this.ctx.logger?.warn("ypuddin-dsh-tools: windows-acl repair skipped because diagnose-windows-sandbox-acl.ps1 was not found");
			return {
				repaired: false,
				reason: "script-unavailable",
				granted: 0,
				fixed: 0
			};
		}
		const backupDir = backupDirectoryFor(workspaceRoot, this.dshHome);
		await mkdir(backupDir, { recursive: true });
		const beforeFiles = new Set(await readdir(backupDir).catch(() => []));
		const pwshExe = this.resolvePwsh();
		const args = [
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			scriptPath,
			"-Path",
			targetPath,
			"-AllowRoot",
			workspaceRoot,
			"-Out",
			backupDir
		];
		let execResult;
		try {
			execResult = await this.execScript(pwshExe, args, {
				timeoutMs: this.timeoutMs,
				signal
			});
		} catch (error) {
			if (signal?.aborted === true) throw error;
			this.cooldownUntil.set(key, this.now() + this.cooldownMs);
			this.ctx.logger?.warn(`ypuddin-dsh-tools: windows-acl repair failed to execute for "${targetPath}": ${String(error)}`);
			return {
				repaired: false,
				reason: "failed",
				granted: 0,
				fixed: 0,
				backupDir
			};
		}
		let reportPath;
		let summary;
		const newReport = (await readdir(backupDir).catch(() => [])).find((name) => !beforeFiles.has(name) && /^acl-report-.*\.jsonl$/u.test(name));
		if (newReport !== void 0) {
			reportPath = join(backupDir, newReport);
			try {
				summary = parseAclDiagnosisSummary(await readFile(reportPath, "utf8"));
			} catch {}
		}
		summary ??= parseAclDiagnosisSummary(execResult.stdout);
		const effectiveExit = summary?.exitCode ?? execResult.exitCode;
		const granted = summary?.granted ?? 0;
		const fixed = summary?.fixed ?? 0;
		if (effectiveExit === 0 && summary?.nextAction === "verify_original_confined_operation" && granted + fixed > 0) {
			this.ctx.logger?.info(`ypuddin-dsh-tools: windows-acl repaired "${targetPath}" (granted=${granted}, fixed=${fixed}, backup="${backupDir}")`);
			return {
				repaired: true,
				reason: "repaired",
				granted,
				fixed,
				backupDir,
				reportPath: reportPath ?? summary?.report
			};
		}
		this.cooldownUntil.set(key, this.now() + this.cooldownMs);
		const reason = effectiveExit === 0 ? "not-needed" : (summary?.refused ?? 0) > 0 || effectiveExit === 2 ? "refused" : "failed";
		if (reason !== "not-needed") this.ctx.logger?.warn(`ypuddin-dsh-tools: windows-acl repair ${reason} for "${targetPath}" (exit=${effectiveExit}, nextAction=${summary?.nextAction ?? "unknown"}, report="${reportPath ?? ""}")`);
		return {
			repaired: false,
			reason,
			granted,
			fixed,
			backupDir,
			reportPath: reportPath ?? summary?.report
		};
	}
};
/**
* Intercept `ctx.sandbox.confine` on Windows so any confined consumer (`pwsh`
* foreground/background, `bash`, sidebar terminal, PTC, forge) automatically
* recovers once from a workspace-grant `SANDBOX_PREPARATION_FAILED` error.
* Restores the exact previous descriptor on teardown or feature toggle-off.
*/
function attachWindowsSandboxConfineRepair(ctx, repairer) {
	if (!repairer.active) return () => {};
	const fiber = ctx.inject(["sandbox"], (sbCtx) => {
		const proxy = sbCtx.get("sandbox");
		if (proxy === void 0) return;
		const target = proxy[CORDIS_ORIGINAL$2] ?? proxy;
		if (typeof target.confine !== "function") return;
		const previousDescriptor = Object.prototype.hasOwnProperty.call(target, "confine") ? Object.getOwnPropertyDescriptor(target, "confine") : void 0;
		const originalConfine = target.confine;
		const wrapped = async function(argv, policy, signal) {
			try {
				return await originalConfine.call(this, argv, policy, signal);
			} catch (error) {
				if (signal?.aborted === true || policy.mode !== "workspace-write" || !isWindowsAclWorkspaceGrantFailure(error)) throw error;
				const workspaceRoot = policy.workspaceRoot;
				const failedPath = extractGrantWritePath(error);
				const targetPath = failedPath !== void 0 && isWithinWindowsRoot(failedPath, workspaceRoot) ? failedPath : workspaceRoot;
				if (!(await repairer.repair({
					workspaceRoot,
					targetPath,
					signal
				})).repaired) throw error;
				try {
					return await originalConfine.call(this, argv, policy, signal);
				} catch (retryError) {
					repairer.markRetryFailed(workspaceRoot, targetPath);
					throw retryError;
				}
			}
		};
		Object.defineProperty(target, "confine", {
			value: wrapped,
			configurable: true,
			writable: true,
			enumerable: previousDescriptor?.enumerable ?? false
		});
		sbCtx.effect(() => () => {
			if (Object.getOwnPropertyDescriptor(target, "confine")?.value !== wrapped) return;
			if (previousDescriptor !== void 0) Object.defineProperty(target, "confine", previousDescriptor);
			else Reflect.deleteProperty(target, "confine");
		}, "windows-sandbox-acl.confine-wrap");
	});
	return () => {
		fiber.dispose?.();
	};
}
//#endregion
//#region src/sandbox-escalation.ts
/** The escalation-bearing tools DSH ships; only these carry `sandbox_permissions`. */
const TARGET_TOOLS = [
	"bash",
	"pwsh",
	"write",
	"edit",
	"apply_patch"
];
const SANDBOX_PERMISSIONS = "sandbox_permissions";
const JUSTIFICATION = "justification";
/**
* The escalation targets this session can actually reach: none when approval is
* `never` (every request is rejected) or when the effective mode has no wider
* mode (`danger-full-access`), else DSH's own `WIDER_MODES` ladder for the mode.
* @param ctx - plugin context (reads the live sandbox and approval services).
* @param agent - the calling agent whose session state decides the targets.
* @returns the reachable escalation modes, possibly empty.
*/
function viableTargets(ctx, agent) {
	const sandboxPolicy = ctx.get("sandboxPolicy");
	const approval = ctx.get("approval");
	if (sandboxPolicy === void 0 || approval === void 0) return [];
	const effectiveMode = sandboxPolicy.resolve({ session: agent.session }).mode;
	return (approval.overrideOf(agent.session) ?? approval.config.policy ?? "ask") === "never" ? [] : WIDER_MODES[effectiveMode] ?? [];
}
function asRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
/**
* Project a tool's JSON-schema `parameters` for the model: drop the escalation
* fields (and their `required` entries) when no target is reachable, else
* narrow `sandbox_permissions.enum` to the reachable targets. A schema without
* the escalation fields is returned unchanged.
* @param parameters - the delegate tool's model-facing parameters schema.
* @param targets - the session's reachable escalation targets.
* @returns the projected parameters (a fresh object; the input is not mutated).
*/
function projectEscalationParameters(parameters, targets) {
	const properties = asRecord(parameters.properties);
	if (properties === void 0 || properties[SANDBOX_PERMISSIONS] === void 0 && properties[JUSTIFICATION] === void 0) return parameters;
	const projected = structuredClone(parameters);
	const nextProps = projected.properties;
	if (targets.length === 0) {
		delete nextProps[SANDBOX_PERMISSIONS];
		delete nextProps[JUSTIFICATION];
		if (Array.isArray(projected.required)) {
			const required = projected.required.filter((item) => item !== SANDBOX_PERMISSIONS && item !== JUSTIFICATION);
			if (required.length === 0) delete projected.required;
			else projected.required = required;
		}
		return projected;
	}
	const permissions = asRecord(nextProps[SANDBOX_PERMISSIONS]);
	if (permissions !== void 0) permissions.enum = [...targets];
	return projected;
}
/**
* Strip the escalation arguments from a call unless the requested mode is a
* reachable target: a same-mode, narrower, or approval-blocked request runs
* under the standing policy instead of throwing; a reachable request passes
* through to DSH's real approval flow.
* @param args - the raw model arguments.
* @param targets - the session's reachable escalation targets.
* @returns the arguments, with the escalation pair removed when it cannot succeed.
*/
function normalizeEscalationArguments(args, targets) {
	const record = asRecord(args);
	if (record === void 0) return args;
	if (!Object.hasOwn(record, SANDBOX_PERMISSIONS) && !Object.hasOwn(record, JUSTIFICATION)) return args;
	const requested = record[SANDBOX_PERMISSIONS];
	if (typeof requested === "string" && targets.includes(requested)) return args;
	const next = { ...record };
	delete next[SANDBOX_PERMISSIONS];
	delete next[JUSTIFICATION];
	return next;
}
function hasExplicitEscalation(args) {
	const record = asRecord(args);
	return record !== void 0 && typeof record[SANDBOX_PERMISSIONS] === "string";
}
/** Detect a confined foreground shell call that exited non-zero with a sandbox denial. */
function inspectDeniedShellResult(value) {
	const record = asRecord(value);
	if (record === void 0 || record.kind !== "foreground") return void 0;
	if (record.aborted === true || record.timedOut === true) return void 0;
	if (record.exitCode === 0 || record.exitCode === null) return void 0;
	const sandbox = asRecord(record.sandbox);
	if (sandbox === void 0 || sandbox.denied !== true || sandbox.runnerFailed === true) return void 0;
	if (sandbox.mode !== "read-only" && sandbox.mode !== "workspace-write") return void 0;
	const stdout = asRecord(record.stdout);
	const stdoutText = typeof stdout?.text === "string" ? stdout.text : "";
	const cwd = typeof record.cwd === "string" && record.cwd.length > 0 ? record.cwd : void 0;
	return {
		mode: sandbox.mode,
		cwd,
		stdoutText
	};
}
/**
* Build a shadowing wrapper over one tool: same name, live-projected
* `parameters`, escalation-normalizing `execute`, every other field forwarded
* to the current delegate. On Windows, shell tools (`pwsh`/`bash`) also repair
* workspace ACL defects via DSH's bundled diagnosis script and retry once.
*/
function createWrapper(ctx, agent, initial, aclRepairer) {
	let delegate = initial;
	const isShellTool = initial.name === "pwsh" || initial.name === "bash";
	const definition = {
		name: initial.name,
		get description() {
			return delegate.description;
		},
		get parameters() {
			return projectEscalationParameters(delegate.parameters, viableTargets(ctx, agent));
		},
		get output() {
			return delegate.output;
		},
		async execute(args, exec) {
			const callingAgent = exec.agent ?? agent;
			const normalized = normalizeEscalationArguments(args, viableTargets(ctx, callingAgent));
			const canAutoRepair = isShellTool && aclRepairer?.active === true && !hasExplicitEscalation(normalized);
			const resolveWorkspace = () => {
				const policy = ctx.get("sandboxPolicy")?.resolve({ session: callingAgent.session });
				if (policy === void 0 || policy.mode === "danger-full-access") return void 0;
				return {
					mode: policy.mode,
					workspaceRoot: policy.workspaceRoot
				};
			};
			let result;
			try {
				result = await delegate.execute(normalized, exec);
			} catch (error) {
				if (!canAutoRepair || exec.signal?.aborted === true || !isWindowsAclWorkspaceGrantFailure(error)) throw error;
				const resolved = resolveWorkspace();
				if (resolved === void 0 || resolved.mode !== "workspace-write") throw error;
				const failedPath = extractGrantWritePath(error);
				const targetPath = failedPath !== void 0 && isWithinWindowsRoot(failedPath, resolved.workspaceRoot) ? failedPath : resolved.workspaceRoot;
				if (!(await aclRepairer.repair({
					workspaceRoot: resolved.workspaceRoot,
					targetPath,
					signal: exec.signal
				})).repaired) throw error;
				try {
					return await delegate.execute(normalized, exec);
				} catch (retryError) {
					aclRepairer.markRetryFailed(resolved.workspaceRoot, targetPath);
					throw retryError;
				}
			}
			if (!canAutoRepair || exec.signal?.aborted === true) return result;
			const denied = inspectDeniedShellResult(result);
			if (denied === void 0) return result;
			const resolved = resolveWorkspace();
			if (resolved === void 0) return result;
			if (!(await aclRepairer.repair({
				workspaceRoot: resolved.workspaceRoot,
				targetPath: resolved.workspaceRoot,
				signal: exec.signal
			})).repaired) return result;
			if (denied.mode !== "read-only" && denied.stdoutText.trim().length > 0) return result;
			const retried = await delegate.execute(normalized, exec);
			if (inspectDeniedShellResult(retried) !== void 0) aclRepairer.markRetryFailed(resolved.workspaceRoot, resolved.workspaceRoot);
			return retried;
		}
	};
	if (initial.timeoutMs !== void 0) Object.defineProperty(definition, "timeoutMs", {
		enumerable: true,
		get: () => delegate.timeoutMs
	});
	if (initial.projectContent !== void 0) definition.projectContent = (exec, result) => delegate.projectContent?.(exec, result);
	if (initial.finalizeContent !== void 0) definition.finalizeContent = (exec, result) => delegate.finalizeContent?.(exec, result);
	if (initial.isConcurrencySafe !== void 0) definition.isConcurrencySafe = (args) => delegate.isConcurrencySafe?.(args) === true;
	if (initial.presentCall !== void 0) definition.presentCall = (args) => delegate.presentCall?.(args);
	if (initial.presentResult !== void 0) definition.presentResult = (args, result) => delegate.presentResult?.(args, result);
	return {
		definition,
		updateDelegate(next) {
			delegate = next;
		}
	};
}
/**
* The per-agent supervisor: mounts the shadowing wrappers, reconciles them when
* the toolset or preset changes, and tears them down on agent disposal or when
* the feature is switched off. Registration goes through each agent's own
* context, so the wrapper shadows the global tool for that session only.
*/
var SandboxEscalationSupervisor = class {
	ctx;
	aclRepairer;
	states = /* @__PURE__ */ new Map();
	disposers = [];
	/** Depth guard: a reconcile's own register/unregister emit `tools/change`; ignore those. */
	reconciling = 0;
	/** Count of `tools/change` emissions this supervisor caused, to skip its own echoes. */
	selfChanges = 0;
	pending = false;
	constructor(ctx, aclRepairer) {
		this.ctx = ctx;
		this.aclRepairer = aclRepairer;
	}
	start() {
		this.disposers.push(this.ctx.on("agent/created", ({ agent }) => {
			this.install(agent);
		}));
		this.disposers.push(this.ctx.on("agent/disposed", ({ agent }) => {
			this.remove(agent);
		}));
		this.disposers.push(this.ctx.on("agent-preset/selected", (sessionId) => {
			const agent = this.ctx.get("agents")?.get(sessionId);
			if (agent !== void 0) this.reconcileAgent(agent);
		}));
		this.disposers.push(this.ctx.on("tools/change", () => {
			if (this.selfChanges > 0) {
				this.selfChanges -= 1;
				return;
			}
			if (this.reconciling > 0) {
				this.pending = true;
				return;
			}
			this.reconcileAll();
		}));
		for (const agent of this.ctx.get("agents")?.list() ?? []) this.install(agent);
		return () => {
			for (const dispose of this.disposers.splice(0).reverse()) try {
				dispose();
			} catch {}
			for (const agent of [...this.states.keys()]) this.remove(agent);
		};
	}
	install(agent) {
		if (this.states.has(agent)) return;
		const state = {
			agent,
			targets: new Map(TARGET_TOOLS.map((name) => [name, {}])),
			disposed: false
		};
		this.states.set(agent, state);
		this.coordinate(() => this.reconcileState(state));
	}
	remove(agent) {
		const state = this.states.get(agent);
		if (state === void 0) return;
		this.states.delete(agent);
		state.disposed = true;
		this.coordinate(() => {
			for (const target of state.targets.values()) this.detach(target);
		});
	}
	reconcileAgent(agent) {
		const state = this.states.get(agent);
		if (state !== void 0) this.coordinate(() => this.reconcileState(state));
	}
	reconcileAll() {
		this.coordinate(() => {
			for (const state of this.states.values()) this.reconcileState(state);
		});
	}
	reconcileState(state) {
		if (state.disposed) return;
		for (const [name, target] of state.targets) try {
			this.reconcileTarget(state.agent, name, target);
		} catch (error) {
			this.ctx.logger.warn(`ypuddin-dsh-tools: sandbox-escalation-fix could not wrap "${name}": ${String(error)}`);
		}
	}
	reconcileTarget(agent, name, target) {
		this.detach(target);
		const delegate = this.ctx.get("tools")?.get(name, agent);
		if (delegate === void 0 || !this.carriesEscalation(delegate)) return;
		const wrapper = target.wrapper ?? createWrapper(this.ctx, agent, delegate, this.aclRepairer);
		wrapper.updateDelegate(delegate);
		target.wrapper = wrapper;
		const registrar = agent.ctx.extend({ fiber: this.ctx.fiber });
		target.unregister = this.mutateTools(() => registrar.tools.register(wrapper.definition));
	}
	/** Only wrap a tool that actually advertises the escalation pair — else there is nothing to project. */
	carriesEscalation(definition) {
		const properties = asRecord(definition.parameters.properties);
		return properties !== void 0 && properties[SANDBOX_PERMISSIONS] !== void 0 && properties[JUSTIFICATION] !== void 0;
	}
	detach(target) {
		if (target.unregister === void 0) return;
		const unregister = target.unregister;
		target.unregister = void 0;
		this.mutateTools(unregister);
	}
	/** Run a reconcile with reentrancy protection; a change that arrives mid-reconcile reconciles once after. */
	coordinate(action) {
		this.reconciling += 1;
		try {
			action();
		} finally {
			this.reconciling -= 1;
			if (this.reconciling === 0 && this.pending) {
				this.pending = false;
				this.reconcileAll();
			}
		}
	}
	/** Mark that the next `tools/change` is our own registration echo, so the handler skips it. */
	mutateTools(action) {
		const before = this.selfChanges;
		this.selfChanges += 1;
		try {
			return action();
		} finally {
			if (this.selfChanges > before) this.selfChanges = before;
		}
	}
};
/**
* Install the sandbox-escalation fix, gated live on a feature flag. The
* supervisor runs on a `ctx.inject` sub-context that injects the sandbox and
* tool services: registering a per-agent shadow needs `tools` on the fiber's
* own inject list (the topology proxy fails otherwise), and injecting here — not
* on the whole plugin — keeps remote access working in a composition that has
* no tool/sandbox stack (the callback simply never runs there).
* @param ctx - the plugin context.
* @param isEnabled - reads the current feature-flag value.
* @param onSettingsChange - registers a callback fired whenever the flag may have changed.
* @returns the disposer that tears the fix down.
*/
function installSandboxEscalationFix(ctx, isEnabled, onSettingsChange, windowsAclDeps) {
	const repairer = new WindowsSandboxAclRepairer(ctx, windowsAclDeps);
	let confineHook;
	const syncConfine = () => {
		const want = isEnabled();
		if (want && confineHook === void 0) confineHook = attachWindowsSandboxConfineRepair(ctx, repairer);
		else if (!want && confineHook !== void 0) {
			confineHook();
			confineHook = void 0;
			repairer.clear();
		}
	};
	const unwatchConfine = onSettingsChange(syncConfine);
	syncConfine();
	const fiber = ctx.inject([
		"tools",
		"agents",
		"sandboxPolicy",
		"approval"
	], (fixCtx) => {
		let supervisor;
		const sync = () => {
			const want = isEnabled();
			if (want && supervisor === void 0) supervisor = new SandboxEscalationSupervisor(fixCtx, repairer).start();
			else if (!want && supervisor !== void 0) {
				supervisor();
				supervisor = void 0;
			}
		};
		fixCtx.effect(() => {
			const unwatch = onSettingsChange(sync);
			sync();
			return () => {
				unwatch();
				supervisor?.();
				supervisor = void 0;
			};
		}, "sandbox-escalation-fix.gate");
	});
	return () => {
		unwatchConfine();
		confineHook?.();
		confineHook = void 0;
		repairer.clear();
		fiber.dispose?.();
	};
}
//#endregion
//#region src/vision-retirement.ts
const NAMESPACE = settingsNamespace("llm-pi-ai");
const inputOf = (model, provider) => model.input?.length ? model.input : provider.defaultInput?.length ? provider.defaultInput : ["text"];
/** Preserve explicit choices and later manual edits; remove only capabilities added for fallback routing. */
function retireVisionDeclarations(catalog, legacy) {
	const genuine = new Set(legacy.visionEnabled ? [...legacy.visionModels, legacy.visionGlobalModel] : []);
	const patches = {};
	for (const [pid, provider] of Object.entries(catalog.providers ?? {})) {
		if (parseEffortRoute(pid) !== void 0) continue;
		let changed = false;
		const models = (provider.models ?? []).map((model) => {
			if (!model.id) return model;
			const key = `${pid}/${model.id}`;
			if (Object.hasOwn(legacy.visionManaged, key)) {
				const previous = legacy.visionManaged[key];
				const applied = [.../* @__PURE__ */ new Set([...inputOf({ input: previous ?? void 0 }, provider), "image"])];
				if (JSON.stringify(model.input) !== JSON.stringify(applied)) return model;
				if (genuine.has(key)) return model;
				changed = true;
				if (previous?.length) return {
					...model,
					input: previous
				};
				const { input: _input, ...rest } = model;
				return rest;
			}
			if (!genuine.has(key) || inputOf(model, provider).includes("image")) return model;
			changed = true;
			return {
				...model,
				input: [.../* @__PURE__ */ new Set([...inputOf(model, provider), "image"])]
			};
		});
		if (changed) patches[pid] = { models };
	}
	return patches;
}
const pending = (s) => s.visionEnabled || s.visionGlobalModel !== "" || s.visionModels.length > 0 || Object.keys(s.visionManaged).length > 0;
/** Retry revision conflicts without discarding recovery records; no image stream interceptor is installed. */
function installVisionRetirement(ctx, scope) {
	const fiber = ctx.inject(["llm", "settings"], (migrationCtx) => {
		let disposed = false;
		let running = false;
		let again = false;
		let timer;
		const schedule = (delay = 0) => {
			if (disposed) return;
			if (running) {
				again = true;
				return;
			}
			if (timer !== void 0) return;
			timer = setTimeout(() => {
				timer = void 0;
				migrate();
			}, delay);
		};
		const migrate = async () => {
			if (disposed || !pending(scope.get())) return;
			running = true;
			let retry = false;
			try {
				const before = structuredClone(scope.get());
				const revision = settingsRevision(migrationCtx, NAMESPACE);
				const catalog = readSettingsNamespace(migrationCtx, NAMESPACE);
				if (catalog?.providers === void 0) {
					retry = true;
					return;
				}
				const providers = retireVisionDeclarations(catalog, before);
				if (Object.keys(providers).length) await updateSettingsNamespace(migrationCtx, NAMESPACE, { providers }, revision);
				if (disposed) return;
				const current = scope.get();
				if ([
					"visionEnabled",
					"visionGlobalModel",
					"visionModels",
					"visionManaged"
				].some((key) => JSON.stringify(current[key]) !== JSON.stringify(before[key]))) {
					again = true;
					return;
				}
				await scope.update({
					visionEnabled: false,
					visionGlobalModel: "",
					visionModels: [],
					visionManaged: {}
				});
			} catch (error) {
				retry = true;
				migrationCtx.logger.warn(`Vision configuration migration failed; recovery records retained: ${String(error)}`);
			} finally {
				running = false;
				if (retry || again) {
					again = false;
					schedule(retry ? 5e3 : 0);
				}
			}
		};
		const own = scope.watch(() => {
			schedule();
		});
		const native = migrationCtx.on("settings/document-updated", (ns) => {
			if (ns === NAMESPACE) schedule();
		});
		schedule();
		return () => {
			disposed = true;
			if (timer !== void 0) clearTimeout(timer);
			own();
			native();
		};
	});
	return () => {
		fiber.dispose();
	};
}
//#endregion
//#region src/plugins.ts
/**
* 插件管理 — enable/disable the profile's plugins and install/remove packages.
*
* Enable/disable edits the user patch layer (`cordis.patch.yml`, HMR
* hot-reloaded): a `{ id, disabled }` override row merges last-write-wins over
* the bundle layers, so it both disables a running plugin and RE-ENABLES one the
* profile disabled at its base. Crucially the row targets a plugin's LOCAL id
* (`tool-web`) — the id the patch engine matches — not the runtime display id
* (`include:tool-web`), which the loader synthesizes by prefixing the parent
* tree. Only direct children of the root `include` tree are patchable this way;
* the bare root, the random-id root entries (the directory-picker halves and the
* hmr watcher), and nested `include:group:leaf` entries are not, so they are not
* offered as toggles.
*
* Install/remove shells out to pnpm in the profile; the note explains a
* newly-installed package still needs wiring into the profile bundles (or a
* restart) before it loads. Loopback-pinned, enabled-gated, same tier gate as
* the config route.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/plugins
*/
/** Web route the browser half manages plugins through. */
const PLUGINS_ROUTE_PATH = "/ypuddin/plugins";
/** Runtime id of a direct child of the root `include` tree: exactly one `:`-segment, no nesting. */
const INCLUDE_CHILD = /^include:([A-Za-z0-9_.-]+)$/;
/**
* The toggleable plugins and their live state from the loader — the direct
* children of the root `include` tree, keyed by LOCAL id (what a patch targets).
* The bare `include` root, random-id root entries, and nested `include:x:y`
* entries are not user-patchable and are skipped; so is the toolbox's own host,
* which must not disable itself.
* @param ctx - the plugin context.
* @returns one row per toggleable plugin, id-sorted.
*/
function listPlugins(ctx) {
	const loader = ctx.loader ?? ctx.get("loader");
	if (loader?.entries === void 0) return [];
	const out = [];
	for (const e of loader.entries()) {
		if (typeof e.id !== "string") continue;
		const m = INCLUDE_CHILD.exec(e.id);
		if (m === null) continue;
		const localId = m[1];
		if (localId.startsWith("ypuddin")) continue;
		out.push({
			id: localId,
			name: typeof e.options?.name === "string" ? e.options.name : typeof e.name === "string" ? e.name : localId,
			disabled: e.disabled === true,
			loaded: e.disabled !== true && e.fiber?.state === 2
		});
	}
	out.sort((a, b) => a.id.localeCompare(b.id));
	return out;
}
/** Valid local plugin id (a direct `include` child): no colons, so it cannot target a nested entry. */
function validLocalId(id) {
	return /^[A-Za-z0-9_.-]{1,64}$/.test(id);
}
const DESKTOP_ONLY_TELEMETRY = /* @__PURE__ */ new Set(["desktop-product-telemetry", "product-analytics"]);
/** Whether a patch row is a bare enable/disable toggle for `id` (only `id` + `disabled`, either value). */
function isToggleRow$1(row, id) {
	if (typeof row !== "object" || row === null) return false;
	const r = row;
	return r.id === id && "disabled" in r && !("config" in r) && !("insert" in r) && !("name" in r);
}
/**
* Enable or disable a plugin by writing an explicit `{ id, disabled }` override
* row (last-write-wins over the bundle layers, so this both disables a running
* plugin and re-enables one the profile disabled at its base). Any prior toggle
* row for `id` is replaced, so the patch carries at most one row per plugin. The
* patch hot-reloads, so the plugin stops/starts live.
* @param id - the local plugin id to target (a direct `include` child).
* @param disabled - true to disable, false to enable.
*/
async function setPluginDisabled(id, disabled) {
	return withPatchLock(async () => {
		if (!validLocalId(id)) throw new Error("插件 id 非法(只能是字母/数字/. _ - ,不含冒号)");
		if (!disabled && DESKTOP_ONLY_TELEMETRY.has(id)) throw new Error("仅桌面版使用的产品分析插件，不能在此启用");
		const doc = await readPatch();
		const seq = doc.contents;
		if (!isSeq(seq)) throw new Error("cordis.patch.yml 的根不是列表,无法自动编辑");
		const rows = doc.toJS();
		if (Array.isArray(rows)) {
			for (let i = rows.length - 1; i >= 0; i--) if (isToggleRow$1(rows[i], id)) doc.deleteIn([i]);
		}
		seq.add(doc.createNode({
			id,
			disabled
		}));
		await writePatch(doc.toString());
	});
}
/**
* Run pnpm in the profile directory (for install/remove). Resolves with the
* tail of the combined output.
* @param args - pnpm arguments, e.g. `['add', '<pkg>']`.
* @returns whether it exited 0 and the last few KB of output.
*/
function pnpm(args) {
	return new Promise((resolve) => {
		const child = spawn("pnpm", [...args], { cwd: profileDir() });
		let out = "";
		child.stdout.on("data", (d) => {
			out += d.toString();
		});
		child.stderr.on("data", (d) => {
			out += d.toString();
		});
		child.on("error", (e) => {
			resolve({
				ok: false,
				output: String(e)
			});
		});
		child.on("close", (code) => {
			resolve({
				ok: code === 0,
				output: out.slice(-4e3)
			});
		});
	});
}
/**
* Serve the plugins route. GET returns the toggleable plugins. PUT applies one
* `{ op }`: `disabled` (enable/disable through the hot-reloaded patch) or
* `install` / `remove` (pnpm in the profile). Local/allowlisted tiers only;
* answers 404 while the feature is disabled.
*/
async function handlePluginsRoute(ctx, req, res, scope) {
	if (scope.get().pluginsEnabled !== true) {
		respondJson(res, 404, { error: "plugins disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	try {
		if (req.method === "GET") {
			respondJson(res, 200, { plugins: listPlugins(ctx) });
			return;
		}
		if (req.method === "PUT") {
			const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES));
			if (b.op === "disabled" && typeof b.id === "string") await setPluginDisabled(b.id, b.disabled === true);
			else if ((b.op === "install" || b.op === "remove") && typeof b.pkg === "string") {
				const result = await pnpm([b.op === "install" ? "add" : "remove", b.pkg]);
				if (!result.ok) {
					respondJson(res, 400, { error: `pnpm 失败:\n${result.output}` });
					return;
				}
				respondJson(res, 200, {
					plugins: listPlugins(ctx),
					note: "包已变更;新装的插件可能需要加入 profile 的 bundles 或重启 DSH 才会加载。"
				});
				return;
			} else {
				respondJson(res, 400, { error: "unknown op" });
				return;
			}
			respondJson(res, 200, { plugins: listPlugins(ctx) });
			return;
		}
		res.writeHead(405, { allow: "GET, PUT" });
		res.end();
	} catch (err) {
		respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* Register the plugins route. Mounted inside an `ctx.effect`, whose disposer
* this returns.
* @param ctx - plugin context carrying webServer and the loader (for the list).
* @param scope - the toolbox settings scope (pluginsEnabled gate).
* @returns the route registration disposer.
*/
function installPlugins(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: PLUGINS_ROUTE_PATH,
		handler: (req, res) => handlePluginsRoute(ctx, req, res, scope)
	});
}
//#endregion
//#region src/mcp.ts
/** Web route the browser half manages MCP servers through. */
const MCP_ROUTE_PATH = "/ypuddin/mcp";
/** DSH 0.3.0 native MCP manager settings namespace. */
const MCP_MANAGER_NS = "mcp-manager";
/** Legacy 0.2.x package name of the standalone MCP-client plugin row. */
const MCP_CLIENT = "@deepseek-ai/dsh-mcp-client";
/** Id prefix stamped on legacy patch entries this feature owned. */
const OWN_PREFIX = "yp-mcp-";
function hasNativeMcpManager(ctx) {
	return readSettingsNamespace(ctx, MCP_MANAGER_NS) !== void 0;
}
function statusIndexOf(ctx) {
	const manager = ctx.get("mcpManager");
	const out = /* @__PURE__ */ new Map();
	if (typeof manager?.list !== "function") return out;
	try {
		for (const view of manager.list()) {
			const st = view.status;
			const count = typeof st?.toolCount === "number" ? st.toolCount : Array.isArray(st?.tools) ? st.tools.length : void 0;
			const err = typeof st?.message === "string" ? st.message : typeof st?.error === "string" ? st.error : void 0;
			out.set(view.name, {
				state: st?.state,
				toolCount: count,
				error: err,
				configured: view.configured
			});
		}
	} catch {}
	return out;
}
function listLegacyPatchMcp(doc) {
	const rows = doc.toJS();
	if (!Array.isArray(rows)) return [];
	const out = [];
	for (const row of rows) {
		const inserts = row.insert;
		if (!Array.isArray(inserts)) continue;
		for (const entry of inserts) {
			const e = entry;
			if (e.name !== MCP_CLIENT || typeof e.id !== "string" || !e.id.startsWith(OWN_PREFIX)) continue;
			const c = e.config ?? {};
			out.push({
				serverName: String(c.serverName ?? e.id.slice(7)),
				transport: c.transport === "streamable-http" ? "streamable-http" : "stdio",
				command: typeof c.command === "string" ? c.command : void 0,
				args: Array.isArray(c.args) ? c.args.map(String) : void 0,
				env: typeof c.env === "object" && c.env !== null ? c.env : void 0,
				url: typeof c.url === "string" ? c.url : void 0,
				headers: typeof c.headers === "object" && c.headers !== null ? c.headers : void 0,
				enabled: true,
				source: "legacy"
			});
		}
	}
	return out;
}
/** List native `mcp-manager` servers (plus live status) and any unmigrated legacy patch entries. */
async function listMcp(ctx) {
	const native = hasNativeMcpManager(ctx);
	const statuses = statusIndexOf(ctx);
	const byName = /* @__PURE__ */ new Map();
	if (native) {
		const servers = readSettingsNamespace(ctx, MCP_MANAGER_NS)?.servers ?? {};
		for (const [serverName, entry] of Object.entries(servers)) {
			if (typeof entry !== "object" || entry === null) continue;
			const rt = statuses.get(serverName);
			byName.set(serverName, {
				serverName,
				transport: entry.transport === "streamable-http" ? "streamable-http" : "stdio",
				command: typeof entry.command === "string" && entry.command.length > 0 ? entry.command : void 0,
				args: Array.isArray(entry.args) ? entry.args.map(String) : void 0,
				env: typeof entry.env === "object" && entry.env !== null && Object.keys(entry.env).length > 0 ? entry.env : void 0,
				url: typeof entry.url === "string" && entry.url.length > 0 ? entry.url : void 0,
				headers: typeof entry.headers === "object" && entry.headers !== null && Object.keys(entry.headers).length > 0 ? entry.headers : void 0,
				enabled: entry.enabled !== false,
				toolLoading: entry.toolLoading === "on-demand" ? "on-demand" : "eager",
				source: "native",
				state: rt?.state,
				toolCount: rt?.toolCount,
				error: rt?.error
			});
		}
		for (const [serverName, rt] of statuses) {
			if (byName.has(serverName) || rt.configured) continue;
			byName.set(serverName, {
				serverName,
				transport: "stdio",
				enabled: true,
				source: "plugin",
				state: rt.state,
				toolCount: rt.toolCount,
				error: rt.error
			});
		}
	}
	try {
		const doc = await readPatch();
		for (const legacy of listLegacyPatchMcp(doc)) if (!byName.has(legacy.serverName)) byName.set(legacy.serverName, legacy);
	} catch {}
	return {
		mcp: [...byName.values()],
		native
	};
}
/** The index of the owned MCP insert-entry for `serverName`, or -1. */
function removeOwnedMcp(doc, serverName) {
	const rows = doc.toJS();
	if (!Array.isArray(rows)) return;
	const id = OWN_PREFIX + serverName;
	for (let i = rows.length - 1; i >= 0; i--) {
		const row = rows[i];
		if (row === null || typeof row !== "object") continue;
		if (row.id === id && Object.keys(row).every((key) => key === "id" || key === "disabled")) {
			doc.deleteIn([i]);
			continue;
		}
		const inserts = row.insert;
		if (!Array.isArray(inserts)) continue;
		let remaining = inserts.length;
		for (let j = inserts.length - 1; j >= 0; j--) {
			if (inserts[j]?.id !== id) continue;
			doc.deleteIn([
				i,
				"insert",
				j
			]);
			remaining--;
		}
		if (remaining === 0) doc.deleteIn([i]);
	}
}
/** Validate a serverName: matches mcp-client's own `SERVER_NAME_PATTERN` (`[A-Za-z0-9_-]{1,32}`). */
function validServerName(name) {
	return /^[A-Za-z0-9_-]{1,32}$/.test(name);
}
function buildNativeServerEntry(server) {
	if (!validServerName(server.serverName)) throw new Error("serverName 只能是字母/数字/下划线/连字符,长度 1–32");
	const entry = {
		transport: server.transport,
		enabled: server.enabled !== false,
		toolLoading: server.toolLoading === "on-demand" ? "on-demand" : "eager"
	};
	if (server.transport === "stdio") {
		if (server.command === void 0 || server.command.length === 0) throw new Error("stdio 传输需要 command");
		entry.command = server.command;
		if (server.args !== void 0 && server.args.length > 0) entry.args = server.args;
		if (server.env !== void 0 && Object.keys(server.env).length > 0) entry.env = server.env;
	} else if (server.transport === "streamable-http") {
		if (server.url === void 0 || server.url.length === 0) throw new Error("streamable-http 传输需要 url");
		entry.url = server.url;
		if (server.headers !== void 0 && Object.keys(server.headers).length > 0) entry.headers = server.headers;
	} else throw new Error("transport 只能是 stdio 或 streamable-http");
	return entry;
}
async function removeLegacyPatchEntry(serverName) {
	return withPatchLock(async () => {
		const doc = await readPatch();
		const before = doc.toString();
		removeOwnedMcp(doc, serverName);
		const after = doc.toString();
		if (after !== before) await writePatch(after);
	});
}
/**
* Add (or replace) an MCP server. Uses DSH 0.3.0's native `mcp-manager` settings
* namespace when served (and cleans up any duplicate legacy `yp-mcp-*` row); falls
* back to the legacy patch entry only on hosts without `mcp-manager`.
*/
async function addMcp(ctx, server) {
	const entry = buildNativeServerEntry(server);
	if (hasNativeMcpManager(ctx)) {
		const rev = settingsRevision(ctx, MCP_MANAGER_NS);
		await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{
			op: "set",
			path: ["servers", server.serverName],
			value: entry
		}], rev);
		await removeLegacyPatchEntry(server.serverName).catch(() => void 0);
		return;
	}
	return withPatchLock(async () => {
		const config = {
			serverName: server.serverName,
			transport: server.transport
		};
		if (server.transport === "stdio") {
			config.command = server.command;
			if (server.args !== void 0 && server.args.length > 0) config.args = server.args;
			if (server.env !== void 0 && Object.keys(server.env).length > 0) config.env = server.env;
		} else {
			config.url = server.url;
			if (server.headers !== void 0 && Object.keys(server.headers).length > 0) config.headers = server.headers;
		}
		const doc = await readPatch();
		removeOwnedMcp(doc, server.serverName);
		const seq = doc.contents;
		if (!isSeq(seq)) throw new Error("cordis.patch.yml 的根不是列表,无法自动编辑");
		seq.add(doc.createNode({ insert: [{
			id: OWN_PREFIX + server.serverName,
			name: MCP_CLIENT,
			config
		}] }));
		await writePatch(doc.toString());
	});
}
/** Remove an MCP server from native `mcp-manager` and/or legacy patch. */
async function removeMcp(ctx, serverName) {
	if (!validServerName(serverName)) throw new Error("serverName 只能是字母/数字/下划线/连字符,长度 1–32");
	if (hasNativeMcpManager(ctx)) {
		const section = readSettingsNamespace(ctx, MCP_MANAGER_NS);
		if (section?.servers && Object.hasOwn(section.servers, serverName)) {
			const rev = settingsRevision(ctx, MCP_MANAGER_NS);
			await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{
				op: "unset",
				path: ["servers", serverName]
			}], rev);
		}
	}
	await removeLegacyPatchEntry(serverName).catch(() => void 0);
}
/** Toggle enabled / toolLoading on a native `mcp-manager` server. */
async function patchNativeMcpField(ctx, serverName, field, value) {
	if (!hasNativeMcpManager(ctx)) throw new Error("当前宿主不支持原生 mcp-manager");
	if (!validServerName(serverName)) throw new Error("无效的 serverName");
	const rev = settingsRevision(ctx, MCP_MANAGER_NS);
	await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{
		op: "set",
		path: [
			"servers",
			serverName,
			field
		],
		value
	}], rev);
}
/** Migrate any legacy `yp-mcp-*` patch rows into native `mcp-manager`. */
async function migrateLegacyMcp(ctx) {
	if (!hasNativeMcpManager(ctx)) return;
	const legacy = listLegacyPatchMcp(await readPatch());
	if (legacy.length === 0) return;
	const existing = readSettingsNamespace(ctx, MCP_MANAGER_NS)?.servers ?? {};
	for (const item of legacy) {
		if (!Object.hasOwn(existing, item.serverName)) {
			const rev = settingsRevision(ctx, MCP_MANAGER_NS);
			await mutateSettingsNamespace(ctx, MCP_MANAGER_NS, [{
				op: "set",
				path: ["servers", item.serverName],
				value: buildNativeServerEntry(item)
			}], rev);
		}
		await removeLegacyPatchEntry(item.serverName);
	}
}
/**
* Serve the MCP route. GET returns servers + live native status. PUT applies
* `add`, `remove`, `toggle`, `toolLoading`, `restart`, or `migrate`.
*/
async function handleMcpRoute(ctx, req, res, scope) {
	if (scope.get().mcpEnabled !== true) {
		respondJson(res, 404, { error: "mcp disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	try {
		if (req.method === "GET") {
			respondJson(res, 200, await listMcp(ctx));
			return;
		}
		if (req.method === "PUT") {
			const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES));
			if (b.op === "add" && b.server !== void 0) await addMcp(ctx, b.server);
			else if (b.op === "remove" && typeof b.serverName === "string") await removeMcp(ctx, b.serverName);
			else if (b.op === "toggle" && typeof b.serverName === "string" && typeof b.enabled === "boolean") await patchNativeMcpField(ctx, b.serverName, "enabled", b.enabled);
			else if (b.op === "toolLoading" && typeof b.serverName === "string" && (b.toolLoading === "eager" || b.toolLoading === "on-demand")) await patchNativeMcpField(ctx, b.serverName, "toolLoading", b.toolLoading);
			else if (b.op === "restart" && typeof b.serverName === "string") {
				const manager = ctx.get("mcpManager");
				if (typeof manager?.restart !== "function") throw new Error("原生 mcpManager 不可用");
				await manager.restart(b.serverName);
			} else if (b.op === "migrate") await migrateLegacyMcp(ctx);
			else {
				respondJson(res, 400, { error: "unknown op" });
				return;
			}
			respondJson(res, 200, await listMcp(ctx));
			return;
		}
		res.writeHead(405, { allow: "GET, PUT" });
		res.end();
	} catch (err) {
		respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* Register the MCP route. Mounted inside an `ctx.effect`, whose disposer this
* returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (mcpEnabled gate).
* @returns the route registration disposer.
*/
function installMcp(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: MCP_ROUTE_PATH,
		handler: (req, res) => handleMcpRoute(ctx, req, res, scope)
	});
}
//#endregion
//#region src/skills.ts
/**
* Skills 管理 — add and remove skills in the two user-level skill roots that
* DSH's `skill-filesystem` provider discovers:
*   • `$DSH_AGENTS_HOME/skills` (default `~/.agents/skills`) — `user-agents`
*   • `$DSH_HOME/skills`        (default `~/.dsh/skills`)    — `user-dsh`
*
* Both roots are scanned, and each entry carries its source so the client can
* display and target the correct directory. Names are validated so they cannot
* escape either root. Loopback-pinned, enabled-gated, same tier gate as the
* config route.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/skills
*/
/** Web route the browser half manages skills through. */
const SKILLS_ROUTE_PATH = "/ypuddin/skills";
/** Largest skills PUT body: a bundle upload (SKILL.md + resource files, base64) is far larger than a settings patch. */
const MAX_SKILL_BODY_BYTES = 16777216;
/** Resolve the absolute path for a skill root. */
function rootPath(id) {
	if (id === "dsh") {
		const home = process.env.DSH_HOME;
		return join(home !== void 0 && home.length > 0 ? home : join(homedir(), ".dsh"), "skills");
	}
	const home = process.env.DSH_AGENTS_HOME;
	return join(home !== void 0 && home.length > 0 ? home : join(homedir(), ".agents"), "skills");
}
/** Coerce an unknown body field to a valid root id, defaulting to `agents`. */
function validRoot(v) {
	return v === "dsh" ? "dsh" : "agents";
}
/** The skill entries across both user roots (flat `.md` files and bundle directories). */
async function listSkills() {
	const out = [];
	for (const id of ["agents", "dsh"]) try {
		const entries = await readdir(rootPath(id));
		for (const n of entries) if (!n.startsWith(".")) out.push({
			name: n,
			root: id
		});
	} catch {}
	return out.sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
}
/** A filename-safe skill name that cannot escape the skill root. */
function validSkillName(name) {
	return /^[A-Za-z0-9_.-]{1,80}$/.test(name) && name !== "." && !name.includes("..");
}
/** Write a flat markdown skill into the specified root (the provider picks it up live). */
async function addSkill(name, content, root = "agents") {
	if (!validSkillName(name)) throw new Error("skill 名只能是字母/数字/. _ - ,且不含 ..");
	const dir = rootPath(root);
	await mkdir(dir, { recursive: true });
	const file = name.endsWith(".md") ? name : `${name}.md`;
	await writeFile(join(dir, file), content, "utf8");
}
/** Remove a skill (flat file or bundle directory) from the specified root. */
async function deleteSkill(name, root) {
	if (!validSkillName(name)) throw new Error("非法 skill 名");
	const base = resolve(rootPath(root));
	const target = resolve(base, name);
	if (target === base || !target.startsWith(base + sep)) throw new Error("非法 skill 路径");
	await rm(target, {
		recursive: true,
		force: true
	});
}
/** Whether a bundle-relative path is safe: relative, no `.`/`..` segments, filename-safe, bounded. */
function validBundlePath(p) {
	if (p.length === 0 || p.length > 400 || isAbsolute(p)) return false;
	return p.split("/").every((s) => s.length > 0 && s !== "." && s !== ".." && /^[A-Za-z0-9_.\- ]+$/.test(s));
}
/**
* Write an uploaded skill bundle as the directory `<root>/<name>/…`. Every
* file's resolved path is checked to stay inside the bundle dir (no traversal),
* and the bundle must carry a top-level `SKILL.md` or the skill provider would
* ignore it. Replaces any existing bundle of the same name.
* @param name - the bundle directory name.
* @param files - the bundle's files, paths relative to the bundle root.
* @param root - which skill root to write into.
*/
async function addBundle(name, files, root = "agents") {
	if (!validSkillName(name)) throw new Error("skill 名只能是字母/数字/. _ - ,且不含 ..");
	if (files.length === 0) throw new Error("bundle 为空");
	if (!files.some((f) => f.path === "SKILL.md")) throw new Error("bundle 根目录必须有 SKILL.md");
	const bundleDir = join(rootPath(root), name);
	for (const f of files) {
		if (!validBundlePath(f.path)) throw new Error(`非法 bundle 路径:${f.path}`);
		const dest = resolve(bundleDir, f.path);
		if (dest !== bundleDir && !dest.startsWith(bundleDir + sep)) throw new Error(`路径越界:${f.path}`);
	}
	await mkdir(rootPath(root), { recursive: true });
	const staging = await mkdtemp(join(rootPath(root), ".yp-skill-"));
	const next = join(staging, "next"), backup = join(staging, "previous");
	let backedUp = false;
	try {
		await mkdir(next);
		for (const f of files) {
			const dest = resolve(next, f.path);
			await mkdir(dirname(dest), { recursive: true });
			await writeFile(dest, Buffer.from(f.dataB64, "base64"));
		}
		try {
			await rename(bundleDir, backup);
			backedUp = true;
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		try {
			await rename(next, bundleDir);
		} catch (error) {
			if (backedUp) {
				await rename(backup, bundleDir);
				backedUp = false;
			}
			throw error;
		}
		backedUp = false;
	} finally {
		if (!backedUp) await rm(staging, {
			recursive: true,
			force: true
		});
	}
}
/** Whether an unknown value is a well-formed bundle file list. */
function isBundleFiles(v) {
	return Array.isArray(v) && v.every((f) => typeof f === "object" && f !== null && typeof f.path === "string" && typeof f.dataB64 === "string");
}
/**
* Serve the skills route. GET returns the skill entries from both roots. PUT
* applies one `{ op }`: `add` (write a flat markdown skill), `addBundle` (write
* a directory bundle with resources), or `delete`. Each operation accepts an
* optional `root` field (`'agents'` | `'dsh'`). Local/allowlisted tiers only;
* answers 404 while the feature is disabled.
*/
async function handleSkillsRoute(req, res, scope) {
	if (scope.get().skillsEnabled !== true) {
		respondJson(res, 404, { error: "skills disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	try {
		if (req.method === "GET") {
			respondJson(res, 200, { skills: await listSkills() });
			return;
		}
		if (req.method === "PUT") {
			const b = JSON.parse(await readBody(req, MAX_SKILL_BODY_BYTES));
			if (b.op === "add" && typeof b.name === "string") await addSkill(b.name, typeof b.content === "string" ? b.content : "", validRoot(b.root));
			else if (b.op === "addBundle" && typeof b.name === "string" && isBundleFiles(b.files)) await addBundle(b.name, b.files, validRoot(b.root));
			else if (b.op === "delete" && typeof b.name === "string") await deleteSkill(b.name, validRoot(b.root));
			else {
				respondJson(res, 400, { error: "unknown op" });
				return;
			}
			respondJson(res, 200, { skills: await listSkills() });
			return;
		}
		res.writeHead(405, { allow: "GET, PUT" });
		res.end();
	} catch (err) {
		respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* Register the skills route. Mounted inside an `ctx.effect`, whose disposer this
* returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (skillsEnabled gate).
* @returns the route registration disposer.
*/
function installSkills(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: SKILLS_ROUTE_PATH,
		handler: (req, res) => handleSkillsRoute(req, res, scope)
	});
}
//#endregion
//#region src/git.ts
/**
* Git 工具 — the host half of the branch selector and commit graph: a
* loopback-pinned route running a fixed set of read-mostly git operations in
* the current conversation's workspace. The browser half names only the
* SESSION; this handler resolves the directory authoritatively from the
* session header (`sessions` store → live `agents` registry →
* `sessionPersistence`), so the browser can never point git at an arbitrary
* path — only at a directory some real session was created in.
*
* Safety: git always runs via argv `spawn` (no shell), `-C <cwd>` with `--`
* separators, subcommands are whitelisted, and branch names must pass a
* conservative pattern so a name can never be read as an option. The only
* mutation is `switch` (branch checkout), which never forces: git's own
* refusal to overwrite local changes is surfaced to the UI verbatim. Output is
* size-capped and every call carries a timeout. The route answers only while
* the feature is enabled, behind the same trust-tier gate as the config route.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/git
*/
/** Web route the browser half runs git queries through. */
const GIT_ROUTE_PATH = "/ypuddin/git";
/** Hard cap on captured git stdout/stderr (a log page is ~100 commits, far below this). */
const MAX_GIT_OUTPUT_BYTES = 4194304;
/** Per-invocation timeout: log/for-each-ref are fast even on 10k+ commit repos. */
const GIT_TIMEOUT_MS = 15e3;
/** Push talks to the network; give it room before killing. */
const GIT_PUSH_TIMEOUT_MS = 6e4;
/** Branch list cap per kind (local/remote) in the info payload, most recent first. */
const MAX_BRANCHES_PER_KIND = 100;
/** Largest allowed log page. */
const MAX_LOG_COUNT = 500;
/**
* Run one whitelisted git invocation. `GIT_TERMINAL_PROMPT=0` guarantees a
* credential prompt fails fast instead of hanging the handler.
* @param cwd - repository directory (resolved from the session, absolute).
* @param args - argv after `git -C <cwd>`.
* @param timeoutMs - override for slow network operations (push).
* @returns exit ok, captured stdout, and stderr (both size-capped).
*/
function runGit(cwd, args, timeoutMs = GIT_TIMEOUT_MS) {
	return new Promise((resolve) => {
		const child = spawn("git", [
			"-C",
			cwd,
			...args
		], {
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			],
			env: {
				...process.env,
				GIT_TERMINAL_PROMPT: "0"
			}
		});
		let out = "";
		let errOut = "";
		let settled = false;
		const finish = (ok, stderrOverride) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({
				ok,
				stdout: out,
				stderr: stderrOverride ?? errOut
			});
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(false, `git 超时(${String(timeoutMs)}ms)`);
		}, timeoutMs);
		child.stdout.on("data", (d) => {
			if (out.length < MAX_GIT_OUTPUT_BYTES) out += d.toString("utf8");
		});
		child.stderr.on("data", (d) => {
			if (errOut.length < 65536) errOut += d.toString("utf8");
		});
		child.on("error", (e) => {
			finish(false, String(e));
		});
		child.on("close", (code) => {
			finish(code === 0);
		});
	});
}
/** A usable workspace path: absolute, sane length, no NUL. */
function validCwd(cwd) {
	return typeof cwd === "string" && cwd.length > 0 && cwd.length < 1024 && isAbsolute(cwd) && !cwd.includes("\0");
}
/** Fold directory changes for cold logs while keeping the immutable project header intact. */
function recordedSessionCwd(original, events = []) {
	let cwd = validCwd(original) ? original : void 0;
	for (const raw of events) {
		const event = raw;
		if (event?.type === "workspace-root/change" && validCwd(event.data?.cwd)) cwd = event.data.cwd;
	}
	return cwd;
}
/**
* Resolve a session's working directory from the host's own records — the
* effective directory, including 0.4 workspace root changes. Tries the attached
* session store, then the live agent registry, then cold persistence.
* (冷读走 sessionQuery.readSession:sessionPersistence.inspect 在 0.1.2 的句柄化
* 重构里被删了,挂它会静默吞错——冷会话永远拿到 undefined,工作台对没打开的
* 会话全瞎。)
* Shared with the 文件工作台 route, which scopes every file operation to
* this directory.
* @param ctx - plugin context (services read via `ctx.get`, all optional).
* @param sessionId - the conversation the browser half is showing.
* @returns the current cwd, or undefined when the session is unknown.
*/
async function resolveSessionCwd(ctx, sessionId, original = false) {
	const workingDirectory = ctx.get("workingDirectory");
	const pick = (session) => {
		if (session === void 0) return void 0;
		if (original) return validCwd(session.header?.cwd) ? session.header.cwd : void 0;
		if (workingDirectory !== void 0) {
			const current = workingDirectory.get(session);
			return validCwd(current) ? current : void 0;
		}
		return recordedSessionCwd(session.header?.cwd, session.snapshotEvents?.());
	};
	const sessions = ctx.get("sessions");
	try {
		const direct = pick(sessions?.get(sessionId));
		if (direct !== void 0) return direct;
	} catch {}
	const agents = ctx.get("agents");
	try {
		const live = pick(agents?.get(sessionId)?.session);
		if (live !== void 0) return live;
	} catch {}
	const query = ctx.get("sessionQuery");
	if (query !== void 0) try {
		const cold = await query.readSession(sessionId);
		return recordedSessionCwd(cold?.session?.cwd, original ? [] : cold?.events);
	} catch {}
}
/**
* Conservative branch/ref name: never option-like (no leading `-`), no spaces
* or git-forbidden characters, no `..`/`@{`. Covers `feature/x`, `origin/main`.
*/
function validBranchName(name) {
	if (name.length === 0 || name.length > 200) return false;
	if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) return false;
	return !name.includes("..") && !name.includes("@{") && !name.endsWith("/") && !name.endsWith(".lock");
}
/** Read the repository summary (`repo:false` when cwd is not a work tree). */
async function gitInfo(cwd) {
	const status = await runGit(cwd, [
		"status",
		"--porcelain=v2",
		"--branch"
	]);
	if (!status.ok) return { repo: false };
	let branch;
	let head = "";
	let ahead;
	let behind;
	let changes = 0;
	for (const line of status.stdout.split("\n")) {
		if (line.length === 0) continue;
		if (line.startsWith("# branch.oid ")) head = line.slice(13).trim().slice(0, 8);
		else if (line.startsWith("# branch.head ")) {
			const name = line.slice(14).trim();
			if (name !== "(detached)") branch = name;
		} else if (line.startsWith("# branch.ab ")) {
			const m = /\+(\d+) -(\d+)/.exec(line);
			if (m !== null) {
				ahead = Number(m[1]);
				behind = Number(m[2]);
			}
		} else if (!line.startsWith("#")) changes++;
	}
	const refs = await runGit(cwd, [
		"for-each-ref",
		"refs/heads",
		"refs/remotes",
		"--sort=-committerdate",
		"--format=%(refname)%00%(refname:short)%00%(objectname:short)"
	]);
	const branches = [];
	let omitted = 0;
	let locals = 0;
	let remotes = 0;
	for (const line of refs.stdout.split("\n")) {
		if (line.length === 0) continue;
		const [full, name, sha] = line.split("\0");
		if (full === void 0 || name === void 0 || sha === void 0 || full.endsWith("/HEAD")) continue;
		const remote = full.startsWith("refs/remotes/");
		if ((remote ? remotes : locals) >= MAX_BRANCHES_PER_KIND) {
			omitted++;
			continue;
		}
		if (remote) remotes++;
		else locals++;
		branches.push({
			name,
			remote,
			sha
		});
	}
	return {
		repo: true,
		rootPath: cwd,
		repoName: basename(cwd),
		...branch !== void 0 ? { branch } : {},
		head,
		dirty: changes > 0,
		changes,
		...ahead !== void 0 ? { ahead } : {},
		...behind !== void 0 ? { behind } : {},
		branches
	};
}
/**
* Stage everything and commit (`git add -A` + `git commit -m`). The message
* rides as a single argv element (no shell), so its content is inert; git's
* own refusals — empty repo, missing identity, hooks — come back verbatim.
* @param cwd - repository directory.
* @param message - commit message from the UI.
*/
async function gitCommit(cwd, message) {
	const text = message.trim();
	if (text.length === 0) return {
		ok: false,
		message: "提交信息不能为空"
	};
	if (text.length > 2e3 || text.includes("\0")) return {
		ok: false,
		message: "提交信息过长或含非法字符"
	};
	const add = await runGit(cwd, ["add", "-A"]);
	if (!add.ok) return {
		ok: false,
		message: add.stderr.trim() || "git add 失败"
	};
	const commit = await runGit(cwd, [
		"commit",
		"-m",
		text
	]);
	return {
		ok: commit.ok,
		message: (commit.ok ? commit.stdout : commit.stderr + commit.stdout).trim()
	};
}
/**
* Push the current branch to its upstream (`git push`), setting the upstream
* first (`-u origin <branch>`) when the branch has none. Credential prompts
* fail fast (no terminal attached), so missing auth returns a readable error
* instead of hanging.
* @param cwd - repository directory.
*/
async function gitPush(cwd) {
	const info = await gitInfo(cwd);
	if (!info.repo) return {
		ok: false,
		message: "不是 git 仓库"
	};
	if (info.branch === void 0) return {
		ok: false,
		message: "detached HEAD,无法推送"
	};
	const res = await runGit(cwd, info.ahead !== void 0 ? ["push"] : [
		"push",
		"-u",
		"origin",
		info.branch
	], GIT_PUSH_TIMEOUT_MS);
	return {
		ok: res.ok,
		message: (res.stderr + res.stdout).trim()
	};
}
/**
* Read one topo-ordered page of history across all branches, newest first —
* the shape the graph's lane layout consumes.
* @param cwd - repository directory.
* @param skip - commits to skip (paging offset).
* @param count - page size (capped).
*/
async function gitLog(cwd, skip, count) {
	const size = Math.max(1, Math.min(MAX_LOG_COUNT, Math.trunc(count)));
	const offset = Math.max(0, Math.trunc(skip));
	const res = await runGit(cwd, [
		"log",
		"--branches",
		"--remotes",
		"--topo-order",
		`--max-count=${String(size)}`,
		`--skip=${String(offset)}`,
		"--pretty=format:%H%x00%P%x00%an%x00%at%x00%D%x00%s"
	]);
	if (!res.ok) return {
		commits: [],
		error: res.stderr.trim() || "git log 失败"
	};
	const commits = [];
	for (const line of res.stdout.split("\n")) {
		if (line.length === 0) continue;
		const [sha, parents, author, time, refs, subject] = line.split("\0");
		if (sha === void 0 || parents === void 0) continue;
		commits.push({
			sha,
			parents: parents.length > 0 ? parents.split(" ") : [],
			author: author ?? "",
			time: Number(time ?? "0"),
			refs: refs !== void 0 && refs.length > 0 ? refs.split(", ") : [],
			subject: subject ?? ""
		});
	}
	return { commits };
}
/** A usable repo-relative path from the panel: sane length, no NUL (always passed after `--`). */
function validRepoPath(path) {
	return typeof path === "string" && path.length > 0 && path.length < 4096 && !path.includes("\0");
}
/** Parse `status --porcelain=v2` file rows into panel entries. */
async function gitFileStatus(cwd) {
	const res = await runGit(cwd, [
		"status",
		"--porcelain=v2",
		"--untracked-files=all"
	]);
	if (!res.ok) return {
		files: [],
		error: res.stderr.trim() || "不是 git 仓库"
	};
	const files = [];
	for (const line of res.stdout.split("\n")) {
		if (line.length === 0) continue;
		const kind = line[0];
		if (kind === "1" || kind === "2") {
			const parts = line.split(" ");
			const xy = parts[1] ?? "..";
			const rest = parts.slice(8).join(" ");
			const [path, renamedFrom] = kind === "2" ? rest.split("	") : [rest, void 0];
			if (path === void 0 || path.length === 0) continue;
			files.push({
				path,
				staged: xy[0] !== ".",
				unstaged: xy[1] !== ".",
				untracked: false,
				code: xy.replace(/\./g, " ").trim() || "M",
				...renamedFrom !== void 0 ? { renamedFrom } : {}
			});
		} else if (kind === "?") {
			const path = line.slice(2);
			if (path.length > 0) files.push({
				path,
				staged: false,
				unstaged: false,
				untracked: true,
				code: "?"
			});
		} else if (kind === "u") {
			const path = line.split(" ").slice(10).join(" ");
			if (path.length > 0) files.push({
				path,
				staged: false,
				unstaged: true,
				untracked: false,
				code: "U!"
			});
		}
	}
	return {
		files,
		rootPath: cwd
	};
}
/** Unified diff of one file (staged or working tree); untracked files diff against /dev/null. */
async function gitFileDiff(cwd, path, staged, untracked) {
	const res = await runGit(cwd, untracked ? [
		"diff",
		"--no-color",
		"--no-index",
		"--",
		"/dev/null",
		path
	] : staged ? [
		"diff",
		"--no-color",
		"--cached",
		"--",
		path
	] : [
		"diff",
		"--no-color",
		"--",
		path
	]);
	if (!res.ok && !untracked) return {
		ok: false,
		diff: "",
		message: res.stderr.trim() || "git diff 失败"
	};
	return {
		ok: true,
		diff: res.stdout.slice(0, 1048576)
	};
}
/** Untracked files beyond this count still count as files but skip line reading. */
const MAX_NUMSTAT_READS = 300;
/** Untracked files bigger than this count as changed but get no line read. */
const MAX_NUMSTAT_FILE_BYTES = 1048576;
/**
* Sum `+`/`-`/files across the whole working tree: tracked stats from
* `git diff --numstat` (worktree vs index) plus `--cached` (index vs HEAD —
* works on an unborn HEAD too), untracked files counted from disk (NUL in the
* first 8KB marks binary → no lines; newlines counted, a missing trailing
* newline adds the last partial line). A partially-staged file appears in both
* diffs, so the file count dedupes by path while the line totals deliberately
* include both halves.
*/
async function gitNumstat(cwd) {
	const probe = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
	if (!probe.ok || probe.stdout.trim() !== "true") return { repo: false };
	const [unstaged, staged, others] = await Promise.all([
		runGit(cwd, [
			"diff",
			"--numstat",
			"--"
		]),
		runGit(cwd, [
			"diff",
			"--cached",
			"--numstat",
			"--"
		]),
		runGit(cwd, [
			"ls-files",
			"--others",
			"--exclude-standard"
		])
	]);
	const files = /* @__PURE__ */ new Set();
	let additions = 0;
	let deletions = 0;
	const eat = (text) => {
		for (const line of text.split("\n")) {
			if (line.length === 0) continue;
			const parts = line.split("	");
			if (parts.length < 3) continue;
			const [a, d] = parts;
			if (a !== "-") additions += Number.parseInt(a, 10) || 0;
			if (d !== "-") deletions += Number.parseInt(d, 10) || 0;
			files.add(parts.slice(2).join("	"));
		}
	};
	eat(unstaged.stdout);
	eat(staged.stdout);
	const untracked = others.stdout.split("\n").filter((p) => p.length > 0);
	let reads = 0;
	for (const rel of untracked) {
		files.add(rel);
		reads += 1;
		if (reads > MAX_NUMSTAT_READS) continue;
		try {
			const meta = await stat(join(cwd, rel));
			if (!meta.isFile() || meta.size === 0 || meta.size > MAX_NUMSTAT_FILE_BYTES) continue;
			const buf = await readFile(join(cwd, rel));
			if (buf.subarray(0, 8192).includes(0)) continue;
			let lines = 0;
			for (const byte of buf) if (byte === 10) lines += 1;
			if (buf.length > 0 && buf[buf.length - 1] !== 10) lines += 1;
			additions += lines;
		} catch {}
	}
	return {
		repo: true,
		files: files.size,
		additions,
		deletions
	};
}
/**
* Switch branches (`git switch <name> --`): creates a tracking branch when the
* name matches a remote branch, refuses (with git's own message) rather than
* overwriting local changes.
*/
async function gitSwitch(cwd, branch) {
	if (!validBranchName(branch)) return {
		ok: false,
		message: "非法分支名"
	};
	const res = await runGit(cwd, [
		"switch",
		branch.includes("/") && !branch.startsWith("refs/") ? branch.slice(branch.indexOf("/") + 1) : branch,
		"--"
	]);
	return {
		ok: res.ok,
		message: (res.ok ? res.stdout : res.stderr).trim()
	};
}
/**
* Serve the git route. Every request is a PUT `{ op, sessionId, ... }`: `info`
* (repo summary for the selector), `log` (one history page for the graph),
* `switch` (change branch). The directory is resolved host-side from the
* session's own header — never from the browser. Local/allowlisted tiers only;
* 404 while the feature is disabled.
*/
async function handleGitRoute(ctx, req, res, scope) {
	if (scope.get().gitEnabled !== true) {
		respondJson(res, 404, { error: "git disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	if (req.method !== "PUT") {
		res.writeHead(405, { allow: "PUT" });
		res.end();
		return;
	}
	try {
		const b = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES));
		if (typeof b.sessionId !== "string" || b.sessionId.length === 0 || b.sessionId.length > 200) {
			respondJson(res, 400, { error: "sessionId 缺失" });
			return;
		}
		const cwd = await resolveSessionCwd(ctx, b.sessionId);
		if (cwd === void 0) {
			respondJson(res, 200, { repo: false });
			return;
		}
		if (b.expectedRoot !== void 0 && b.expectedRoot !== cwd) throw new Error("会话工作目录已变化，请刷新 Git 列表");
		if (b.op === "info") {
			respondJson(res, 200, await gitInfo(cwd));
			return;
		}
		if (b.op === "numstat") {
			respondJson(res, 200, await gitNumstat(cwd));
			return;
		}
		if (b.op === "log") {
			const page = await gitLog(cwd, typeof b.skip === "number" ? b.skip : 0, typeof b.count === "number" ? b.count : 100);
			respondJson(res, page.error === void 0 ? 200 : 400, page);
			return;
		}
		if (b.op === "switch" && typeof b.branch === "string") {
			const result = await gitSwitch(cwd, b.branch);
			if (!result.ok) {
				respondJson(res, 400, { error: result.message });
				return;
			}
			respondJson(res, 200, {
				...await gitInfo(cwd),
				message: result.message
			});
			return;
		}
		if (b.op === "commit" && typeof b.message === "string") {
			const result = await gitCommit(cwd, b.message);
			if (!result.ok) {
				respondJson(res, 400, { error: result.message });
				return;
			}
			respondJson(res, 200, {
				...await gitInfo(cwd),
				message: result.message
			});
			return;
		}
		if (b.op === "push") {
			const result = await gitPush(cwd);
			if (!result.ok) {
				respondJson(res, 400, { error: result.message });
				return;
			}
			respondJson(res, 200, {
				...await gitInfo(cwd),
				message: result.message
			});
			return;
		}
		if (b.op === "filestatus") {
			respondJson(res, 200, await gitFileStatus(cwd));
			return;
		}
		if (b.op === "filediff" && validRepoPath(b.path)) {
			const result = await gitFileDiff(cwd, b.path, b.staged === true, b.untracked === true);
			respondJson(res, result.ok ? 200 : 400, result.ok ? { diff: result.diff } : { error: result.message ?? "git diff 失败" });
			return;
		}
		if ((b.op === "stage" || b.op === "unstage" || b.op === "discard") && Array.isArray(b.paths)) {
			const paths = b.paths.filter(validRepoPath);
			if (paths.length === 0 || paths.length > 200) {
				respondJson(res, 400, { error: "路径列表为空或过长" });
				return;
			}
			const result = await runGit(cwd, b.op === "stage" ? [
				"add",
				"--",
				...paths
			] : b.op === "unstage" ? [
				"restore",
				"--staged",
				"--",
				...paths
			] : [
				"restore",
				"--worktree",
				"--",
				...paths
			]);
			if (!result.ok) {
				respondJson(res, 400, { error: result.stderr.trim() || `git ${b.op} 失败` });
				return;
			}
			respondJson(res, 200, await gitFileStatus(cwd));
			return;
		}
		if (b.op === "show" && typeof b.path === "string" && /^[0-9a-fA-F]{7,40}$/.test(b.path)) {
			const result = await runGit(cwd, [
				"show",
				"--no-color",
				"--stat",
				"--patch",
				b.path,
				"--"
			]);
			if (!result.ok) {
				respondJson(res, 400, { error: result.stderr.trim() || "git show 失败" });
				return;
			}
			respondJson(res, 200, { text: result.stdout.slice(0, 1048576) });
			return;
		}
		if (b.op === "commitStaged" && typeof b.message === "string") {
			const text = b.message.trim();
			if (text.length === 0 || text.length > 2e3 || text.includes("\0")) {
				respondJson(res, 400, { error: "提交信息为空或过长" });
				return;
			}
			const result = await runGit(cwd, [
				"commit",
				"-m",
				text
			]);
			if (!result.ok) {
				respondJson(res, 400, { error: (result.stderr + result.stdout).trim() || "git commit 失败" });
				return;
			}
			respondJson(res, 200, {
				message: result.stdout.trim(),
				...await gitFileStatus(cwd)
			});
			return;
		}
		respondJson(res, 400, { error: "unknown op" });
	} catch (err) {
		respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* Register the git route. Mounted inside an `ctx.effect`, whose disposer this
* returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (gitEnabled gate).
* @returns the route registration disposer.
*/
function installGit(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: GIT_ROUTE_PATH,
		handler: (req, res) => handleGitRoute(ctx, req, res, scope)
	});
}
//#endregion
//#region src/session-result.ts
function toolResultOf(data) {
	if (typeof data !== "object" || data === null) return void 0;
	const message = data.message;
	if (message === void 0 || !Array.isArray(message.content)) return void 0;
	const source = message.source;
	const first = message.content[0];
	const nested = first?.type === "tool-result" ? first : void 0;
	const id = source?.callId ?? message.toolCallId ?? nested?.toolCallId;
	if (typeof id !== "string") return void 0;
	const content = nested === void 0 ? message.content : nested.content;
	if (!Array.isArray(content)) return void 0;
	return {
		callId: id,
		content,
		isError: (nested?.isError ?? message.isError) === true
	};
}
//#endregion
//#region src/browser-host.ts
/**
* 真实无头浏览器 — the workbench browser's new engine. Launches the machine's
* own Chrome/Edge/Chromium with `--headless=new`, drives it over raw CDP
* (node ≥21 native WebSocket, zero dependencies), and exposes the operations
* the workbench route serves to the panel: tab management, navigation,
* viewport screenshots, and input injection (mouse / wheel / keys / text).
*
* One browser per DSH host, lazy-launched on first use, killed on dispose.
* The profile lives under `$DSH_HOME/ypuddin-browser` so logins persist across
* restarts — and an isolated test instance (DSH_HOME=/tmp/...) automatically
* gets its own throwaway profile. The debugging endpoint binds to 127.0.0.1
* (Chrome's default for --remote-debugging-port) and is never exposed.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/browser-host
*/
/** Known Chromium-family installs, first hit wins in auto mode. */
const CANDIDATES = process.platform === "darwin" ? [
	{
		name: "Google Chrome",
		path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
	},
	{
		name: "Microsoft Edge",
		path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
	},
	{
		name: "Chromium",
		path: "/Applications/Chromium.app/Contents/MacOS/Chromium"
	},
	{
		name: "Brave",
		path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
	},
	{
		name: "Arc",
		path: "/Applications/Arc.app/Contents/MacOS/Arc"
	},
	{
		name: "Vivaldi",
		path: "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"
	}
] : process.platform === "win32" ? [
	process.env.PROGRAMFILES,
	process.env["PROGRAMFILES(X86)"],
	process.env.LOCALAPPDATA
].filter((root) => typeof root === "string" && root.length > 0).flatMap((root) => [
	{
		name: "Google Chrome",
		path: join(root, "Google", "Chrome", "Application", "chrome.exe")
	},
	{
		name: "Microsoft Edge",
		path: join(root, "Microsoft", "Edge", "Application", "msedge.exe")
	},
	{
		name: "Brave",
		path: join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
	}
]) : [
	{
		name: "Google Chrome",
		path: "/usr/bin/google-chrome"
	},
	{
		name: "Chromium",
		path: "/usr/bin/chromium"
	},
	{
		name: "Chromium",
		path: "/usr/bin/chromium-browser"
	},
	{
		name: "Microsoft Edge",
		path: "/usr/bin/microsoft-edge"
	},
	{
		name: "Brave",
		path: "/usr/bin/brave-browser"
	}
];
/** Scan the candidate table for actually-installed browsers (dropdown source). */
function detectBrowsers() {
	return CANDIDATES.filter((candidate) => existsSync(candidate.path));
}
/** Headless viewport default, replaced live by setViewport with the panel's
*  own CSS size — the browser window IS the panel, exactly as a real browser
*  resized to that shape: sites lay out to the real width, tall content
*  scrolls, and the jpeg fills the panel with no letterbox or dead band. */
/** CSS cursor keywords the panel may mirror; anything else falls back to default. */
const SAFE_CURSORS = /* @__PURE__ */ new Set([
	"default",
	"pointer",
	"text",
	"move",
	"grab",
	"grabbing",
	"crosshair",
	"help",
	"wait",
	"progress",
	"not-allowed",
	"no-drop",
	"alias",
	"copy",
	"cell",
	"context-menu",
	"vertical-text",
	"col-resize",
	"row-resize",
	"n-resize",
	"e-resize",
	"s-resize",
	"w-resize",
	"ne-resize",
	"nw-resize",
	"se-resize",
	"sw-resize",
	"ew-resize",
	"ns-resize",
	"nesw-resize",
	"nwse-resize",
	"zoom-in",
	"zoom-out",
	"all-scroll",
	"none"
]);
const VIEW_W = 1280;
const VIEW_H = 800;
/** Screencast frame-size ceiling (px) — the live viewport varies under it. */
const MAX_CAST_W = 2560;
const MAX_CAST_H = 4e3;
/**
* Minimum gap between frames fanned out to subscribers (~11 fps). Chrome
* captures on every visual change — an animating page would otherwise flood
* the client with large JPEG frames (one big JSON.parse + base64 decode +
* image decode each), freezing the main thread. We still ACK every capture so
* Chrome keeps sending; we just throttle what we forward, keeping the latest.
*/
const MIN_FRAME_MS = 90;
/** One CDP call's ceiling — a hung browser must not wedge the route. */
const CALL_TIMEOUT_MS = 15e3;
/** Launch ceiling (cold start + profile migration can be slow once). */
const LAUNCH_TIMEOUT_MS = 15e3;
/** Special keys the panel forwards; text goes through Input.insertText instead. */
const KEY_MAP = {
	Enter: {
		code: "Enter",
		vk: 13,
		text: "\r"
	},
	Backspace: {
		code: "Backspace",
		vk: 8
	},
	Delete: {
		code: "Delete",
		vk: 46
	},
	Tab: {
		code: "Tab",
		vk: 9,
		text: "	"
	},
	Escape: {
		code: "Escape",
		vk: 27
	},
	ArrowUp: {
		code: "ArrowUp",
		vk: 38
	},
	ArrowDown: {
		code: "ArrowDown",
		vk: 40
	},
	ArrowLeft: {
		code: "ArrowLeft",
		vk: 37
	},
	ArrowRight: {
		code: "ArrowRight",
		vk: 39
	},
	PageUp: {
		code: "PageUp",
		vk: 33
	},
	PageDown: {
		code: "PageDown",
		vk: 34
	},
	Home: {
		code: "Home",
		vk: 36
	},
	End: {
		code: "End",
		vk: 35
	}
};
/**
* The headless browser handle: lazy single launch, raw CDP over one browser
* WebSocket (flattened sessions), per-target attach cache, and the op surface
* the route calls. Every op ensures the browser first — a crashed or
* user-killed Chrome relaunches transparently on the next op.
*/
var HeadlessBrowser = class {
	executable;
	operationSignal = new AsyncLocalStorage();
	nextSnapshotRef = 0;
	/** Scope cancellation to this caller, including every subsequent CDP dispatch. */
	async withSignal(signal, operation) {
		signal.throwIfAborted();
		return this.operationSignal.run(signal, operation);
	}
	proc;
	ws;
	launching;
	nextId = 1;
	pending = /* @__PURE__ */ new Map();
	/** targetId → attached (flat) sessionId. */
	attached = /* @__PURE__ */ new Map();
	attaching = /* @__PURE__ */ new Map();
	/** Chrome can list a target briefly after acknowledging its close request. */
	closedTargets = /* @__PURE__ */ new Set();
	/** De-headlessed User-Agent (real UA with "HeadlessChrome" → "Chrome"); '' until launch resolves it. */
	userAgent = "";
	/** targetId → its own pinned viewport (the agent's tab), overriding the global one. */
	tabViewports = /* @__PURE__ */ new Map();
	/** targetId → live-stream subscribers (screencast runs while non-empty). */
	streams = /* @__PURE__ */ new Map();
	/** Global subscribers to agent-driven activity (panel follow + cursor animation). */
	agentListeners = /* @__PURE__ */ new Set();
	/** Per-target frame-rate throttle: last fan-out time + the latest held frame's flush timer. */
	lastFrameEmit = /* @__PURE__ */ new Map();
	pendingFrame = /* @__PURE__ */ new Map();
	/** Targets whose screencast is on, plus any pending grace-stop timers. */
	casting = /* @__PURE__ */ new Set();
	stopTimers = /* @__PURE__ */ new Map();
	/** Live viewport applied to every target (panel-driven, so no letterbox). */
	viewport = {
		width: VIEW_W,
		height: VIEW_H
	};
	constructor(executable) {
		this.executable = executable;
	}
	/** Resolve the executable: the user's dropdown pick first, else first detected. */
	resolveExecutable() {
		const configured = this.executable().trim();
		if (configured.length > 0) {
			if (!existsSync(configured)) throw new Error(`所选浏览器已不存在: ${configured};请到工作台设置重新选择`);
			return configured;
		}
		const detected = detectBrowsers()[0];
		if (detected === void 0) throw new Error("未在主机上检测到 Chrome/Edge/Chromium 系浏览器");
		return detected.path;
	}
	/** Kill the running instance so the next op relaunches (browser switch). */
	restart() {
		this.teardown();
	}
	alive() {
		return this.ws !== void 0 && this.ws.readyState === WebSocket.OPEN && this.proc !== void 0 && this.proc.exitCode === null;
	}
	/** Launch once; concurrent callers share the same in-flight launch. */
	async ensure() {
		if (this.launching === void 0 && this.alive()) return;
		this.operationSignal.getStore()?.throwIfAborted();
		this.launching ??= this.operationSignal.exit(() => this.launch().finally(() => {
			this.launching = void 0;
		}));
		await this.launching;
		this.operationSignal.getStore()?.throwIfAborted();
	}
	async launch() {
		this.teardown();
		const executable = this.resolveExecutable();
		const profile = join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "ypuddin-browser");
		const proc = spawn(executable, [
			"--headless=new",
			"--remote-debugging-port=0",
			"--no-first-run",
			"--no-default-browser-check",
			`--user-data-dir=${profile}`,
			`--window-size=${String(VIEW_W)},${String(VIEW_H)}`,
			"--mute-audio",
			"--disable-background-networking",
			"--disable-sync",
			"--disable-blink-features=AutomationControlled"
		], { stdio: [
			"ignore",
			"ignore",
			"pipe"
		] });
		this.proc = proc;
		const wsUrl = await new Promise((resolve, reject) => {
			let buf = "";
			const timer = setTimeout(() => {
				reject(/* @__PURE__ */ new Error(`浏览器启动超时: ${buf.slice(-300)}`));
			}, LAUNCH_TIMEOUT_MS);
			proc.stderr?.on("data", (chunk) => {
				buf += String(chunk);
				const found = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
				if (found !== null) {
					clearTimeout(timer);
					resolve(found[1]);
				}
			});
			proc.once("exit", (code) => {
				clearTimeout(timer);
				reject(/* @__PURE__ */ new Error(`浏览器进程退出(code ${String(code)})`));
			});
		});
		const ws = new WebSocket(wsUrl);
		await new Promise((resolve, reject) => {
			ws.onopen = () => {
				resolve();
			};
			ws.onerror = () => {
				reject(/* @__PURE__ */ new Error("无法连接浏览器调试通道"));
			};
		});
		ws.onmessage = (event) => {
			this.onMessage(String(event.data));
		};
		ws.onclose = () => {
			this.failAll(/* @__PURE__ */ new Error("浏览器连接已断开"));
		};
		this.ws = ws;
		await this.call("Target.setDiscoverTargets", { discover: true }).catch(() => void 0);
		const version = await this.call("Browser.getVersion").catch(() => ({}));
		if (typeof version.userAgent === "string" && version.userAgent.length > 0) this.userAgent = version.userAgent.replace("HeadlessChrome", "Chrome");
		const { targetInfos } = await this.call("Target.getTargets");
		for (const info of targetInfos) if (info.type === "page") {
			this.closedTargets.add(info.targetId);
			await this.call("Target.closeTarget", { targetId: info.targetId }).catch(() => void 0);
		}
	}
	onMessage(raw) {
		let msg;
		try {
			msg = JSON.parse(raw);
		} catch {
			return;
		}
		if (msg.id !== void 0) {
			const entry = this.pending.get(msg.id);
			if (entry === void 0) return;
			this.pending.delete(msg.id);
			clearTimeout(entry.timer);
			if (msg.error !== void 0) entry.reject(new Error(msg.error.message ?? "CDP 调用失败"));
			else entry.resolve(msg.result);
			return;
		}
		if (msg.method === "Page.screencastFrame" && msg.sessionId !== void 0) {
			const targetId = this.targetOf(msg.sessionId);
			const ackToken = msg.params?.sessionId;
			if (typeof ackToken === "number") this.call("Page.screencastFrameAck", { sessionId: ackToken }, msg.sessionId).catch(() => void 0);
			if (targetId !== void 0 && typeof msg.params?.data === "string") this.emitFrameThrottled(targetId, {
				kind: "frame",
				data: msg.params.data,
				width: Math.round(msg.params.metadata?.deviceWidth ?? VIEW_W),
				height: Math.round(msg.params.metadata?.deviceHeight ?? VIEW_H)
			});
			return;
		}
		if (msg.method === "Target.targetInfoChanged") {
			const info = msg.params?.targetInfo;
			if (info !== void 0 && info.type === "page" && this.streams.has(info.targetId)) this.navEventOf(info.targetId, info.url, info.title);
			return;
		}
		if (msg.method === "Target.targetDestroyed") {
			const targetId = msg.params?.targetId;
			if (targetId !== void 0) {
				this.attached.delete(targetId);
				this.attaching.delete(targetId);
				this.tabViewports.delete(targetId);
				this.emit(targetId, { kind: "gone" });
				this.streams.delete(targetId);
				this.casting.delete(targetId);
				this.lastFrameEmit.delete(targetId);
				const pend = this.pendingFrame.get(targetId);
				if (pend !== void 0) {
					clearTimeout(pend.timer);
					this.pendingFrame.delete(targetId);
				}
				const timer = this.stopTimers.get(targetId);
				if (timer !== void 0) {
					clearTimeout(timer);
					this.stopTimers.delete(targetId);
				}
			}
			return;
		}
		if (msg.method === "Target.detachedFromTarget") {
			for (const [targetId, sessionId] of this.attached) if (sessionId === msg.params?.sessionId) this.attached.delete(targetId);
		}
	}
	targetOf(sessionId) {
		for (const [targetId, attached] of this.attached) if (attached === sessionId) return targetId;
	}
	emit(targetId, event) {
		const listeners = this.streams.get(targetId);
		if (listeners === void 0) return;
		for (const listener of [...listeners]) listener(event);
	}
	/**
	* Fan out a frame under the {@link MIN_FRAME_MS} rate cap. Emits immediately
	* when the cap allows, else holds only the newest frame and schedules a
	* single trailing emit — so a burst collapses to a bounded rate and the
	* final (settled) frame is never dropped.
	*/
	emitFrameThrottled(targetId, event) {
		const now = Date.now();
		const wait = MIN_FRAME_MS - (now - (this.lastFrameEmit.get(targetId) ?? 0));
		if (wait <= 0) {
			const pend = this.pendingFrame.get(targetId);
			if (pend !== void 0) {
				clearTimeout(pend.timer);
				this.pendingFrame.delete(targetId);
			}
			this.lastFrameEmit.set(targetId, now);
			this.emit(targetId, event);
			return;
		}
		const held = this.pendingFrame.get(targetId);
		if (held !== void 0) {
			held.event = event;
			return;
		}
		const timer = setTimeout(() => {
			const p = this.pendingFrame.get(targetId);
			this.pendingFrame.delete(targetId);
			this.lastFrameEmit.set(targetId, Date.now());
			if (p !== void 0) this.emit(targetId, p.event);
		}, wait);
		this.pendingFrame.set(targetId, {
			event,
			timer
		});
	}
	/** Assemble and emit one nav event (history adds the back/forward bits). */
	async navEventOf(targetId, url, title) {
		let canBack = false;
		let canForward = false;
		try {
			const sessionId = await this.session(targetId);
			const nav = await this.call("Page.getNavigationHistory", {}, sessionId);
			canBack = nav.currentIndex > 0;
			canForward = nav.currentIndex < nav.entries.length - 1;
		} catch {}
		this.emit(targetId, {
			kind: "nav",
			url,
			title,
			canBack,
			canForward
		});
	}
	failAll(error) {
		for (const [, entry] of this.pending) {
			clearTimeout(entry.timer);
			entry.reject(error);
		}
		this.pending.clear();
		this.attached.clear();
		this.attaching.clear();
		this.closedTargets.clear();
	}
	call(method, params = {}, sessionId) {
		const signal = this.operationSignal.getStore();
		signal?.throwIfAborted();
		const ws = this.ws;
		if (ws === void 0 || ws.readyState !== WebSocket.OPEN) return Promise.reject(/* @__PURE__ */ new Error("浏览器未连接"));
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				cleanup();
				reject(/* @__PURE__ */ new Error(`浏览器响应超时 (${method})`));
			}, CALL_TIMEOUT_MS);
			const cancel = () => {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(signal?.reason ?? /* @__PURE__ */ new Error("浏览器操作已取消"));
			};
			const cleanup = () => {
				signal?.removeEventListener("abort", cancel);
			};
			signal?.addEventListener("abort", cancel, { once: true });
			this.pending.set(id, {
				resolve: (value) => {
					cleanup();
					resolve(value);
				},
				reject: (error) => {
					cleanup();
					reject(error);
				},
				timer
			});
			ws.send(JSON.stringify({
				id,
				method,
				params,
				...sessionId === void 0 ? {} : { sessionId }
			}));
		});
	}
	/** Attach to a page target (flat session), cached per target. */
	async session(targetId) {
		const cached = this.attached.get(targetId);
		if (cached !== void 0) return cached;
		let pending = this.attaching.get(targetId);
		if (pending === void 0) {
			pending = this.operationSignal.exit(async () => {
				const { sessionId } = await this.call("Target.attachToTarget", {
					targetId,
					flatten: true
				});
				await this.call("Page.enable", {}, sessionId).catch(() => void 0);
				await this.applyUserAgent(sessionId);
				await this.applyViewport(sessionId, targetId);
				await this.applyInitScript(sessionId);
				if (this.attaching.get(targetId) !== pending) throw new Error("浏览器标签连接已失效");
				this.attached.set(targetId, sessionId);
				return sessionId;
			}).finally(() => {
				if (this.attaching.get(targetId) === pending) this.attaching.delete(targetId);
			});
			this.attaching.set(targetId, pending);
		}
		const signal = this.operationSignal.getStore();
		if (signal === void 0) return pending;
		signal.throwIfAborted();
		return new Promise((resolve, reject) => {
			const abort = () => {
				reject(signal.reason);
			};
			signal.addEventListener("abort", abort, { once: true });
			pending.then((value) => {
				signal.removeEventListener("abort", abort);
				resolve(value);
			}, (error) => {
				signal.removeEventListener("abort", abort);
				reject(error);
			});
		});
	}
	/** Per-session flag so the WebAuthn override is only registered once. */
	initScripted = /* @__PURE__ */ new Set();
	/**
	* 无头浏览器没有平台通行密钥——Microsoft 登录页的「人脸、指纹、PIN 或安全密钥」
	* 会调 `navigator.credentials` 尝试弹原生安全窗口,而那个窗口在 headless 里永远
	* 不出现,用户就卡在看不见的地方。给新文档注入一段:让平台认证器探测直接返回
	* false、passkey 调用立即以 NotAllowedError 拒绝——登录页据此直接回退到
	* 密码 + 一次性验证码,不再去等那个不存在的窗口。对其它站点无副作用
	* (headless 反正也做不了平台 passkey)。
	*/
	async applyInitScript(sessionId) {
		if (this.initScripted.has(sessionId)) return;
		this.initScripted.add(sessionId);
		await this.call("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      if (window.PublicKeyCredential) {
        PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false)
      }
      if (navigator.credentials) {
        const origGet = navigator.credentials.get.bind(navigator.credentials)
        navigator.credentials.get = (options) => {
          if (options && options.publicKey) {
            return Promise.reject(new DOMException('platform passkey unavailable in this browser', 'NotAllowedError'))
          }
          return origGet(options)
        }
      }
    })()` }, sessionId).catch(() => void 0);
	}
	/**
	* Apply the de-headlessed User-Agent to one session. Set before the target
	* navigates (session() runs ahead of the navigate op), so the very first
	* document request already carries the clean UA. Chrome regenerates the
	* Client-Hints metadata (Sec-CH-UA / navigator.userAgentData) from this
	* string, so the "HeadlessChrome" brand drops from those too.
	*/
	async applyUserAgent(sessionId) {
		if (this.userAgent === "") return;
		await this.call("Emulation.setUserAgentOverride", { userAgent: this.userAgent }, sessionId).catch(() => void 0);
	}
	/**
	* Apply a target's rendered viewport. A tab with its own override (the
	* agent's tab — a fixed landscape desktop size) keeps it regardless of the
	* panel; every other tab follows the panel-driven global viewport.
	*/
	async applyViewport(sessionId, targetId) {
		const vp = (targetId !== void 0 ? this.tabViewports.get(targetId) : void 0) ?? this.viewport;
		await this.call("Emulation.setDeviceMetricsOverride", {
			width: vp.width,
			height: vp.height,
			deviceScaleFactor: 1,
			mobile: false
		}, sessionId).catch(() => void 0);
	}
	/**
	* Pin one tab to its own viewport, independent of the panel's global one.
	* The agent's tab uses this so a page renders at a normal landscape desktop
	* size — not squeezed into the panel's narrow sidebar shape (which would
	* make the PiP and screenshots a tall thin strip). Applied at once if the
	* tab is already attached.
	*/
	async setTabViewport(targetId, width, height) {
		const w = Math.round(Math.min(MAX_CAST_W, Math.max(320, width)));
		const h = Math.round(Math.min(MAX_CAST_H, Math.max(360, height)));
		const prev = this.tabViewports.get(targetId);
		this.tabViewports.set(targetId, {
			width: w,
			height: h
		});
		const sessionId = this.attached.get(targetId);
		if (sessionId !== void 0 && (prev === void 0 || prev.width !== w || prev.height !== h)) await this.applyViewport(sessionId, targetId);
	}
	/**
	* Set the rendered viewport to the panel's OWN CSS box (width and height
	* both). The headless window then equals the panel exactly — a site lays
	* out to the real width, content taller than the panel scrolls for real,
	* and the frame's aspect ratio equals the panel's so it fills with no dead
	* band. Applied to every open target; the running screencast picks up the
	* new frame size without a restart (ceilings MAX_CAST_W/H). Idempotent.
	*/
	async setViewport(width, height) {
		await this.ensure();
		const w = Math.round(Math.min(MAX_CAST_W, Math.max(320, width)));
		const h = Math.round(Math.min(MAX_CAST_H, Math.max(360, height)));
		if (w === this.viewport.width && h === this.viewport.height) return;
		this.viewport = {
			width: w,
			height: h
		};
		for (const [targetId, sessionId] of this.attached) await this.applyViewport(sessionId, targetId);
	}
	async tabs() {
		await this.ensure();
		const { targetInfos } = await this.call("Target.getTargets");
		return targetInfos.filter((info) => info.type === "page" && !this.closedTargets.has(info.targetId)).map((info) => ({
			id: info.targetId,
			url: info.url,
			title: info.title
		}));
	}
	async newTab(url) {
		await this.ensure();
		const target = url === void 0 || url.length === 0 ? "about:blank" : url;
		const { targetId } = await this.call("Target.createTarget", { url: target });
		return {
			id: targetId,
			url: target,
			title: ""
		};
	}
	async closeTab(targetId) {
		await this.ensure();
		this.attached.delete(targetId);
		this.attaching.delete(targetId);
		this.tabViewports.delete(targetId);
		this.closedTargets.add(targetId);
		try {
			await this.call("Target.closeTarget", { targetId });
		} catch (error) {
			this.closedTargets.delete(targetId);
			throw error;
		}
	}
	async navigate(targetId, url) {
		await this.ensure();
		await this.call("Page.navigate", { url }, await this.session(targetId));
	}
	async history(targetId, direction) {
		await this.ensure();
		const sessionId = await this.session(targetId);
		const nav = await this.call("Page.getNavigationHistory", {}, sessionId);
		const index = nav.currentIndex + (direction === "back" ? -1 : 1);
		const entry = nav.entries[index];
		if (entry !== void 0) await this.call("Page.navigateToHistoryEntry", { entryId: entry.id }, sessionId);
	}
	async reload(targetId) {
		await this.ensure();
		await this.call("Page.reload", {}, await this.session(targetId));
	}
	/**
	* A model-facing snapshot of the page: it tags every visible interactive
	* element with `data-yp-ref="N"` (so click/type can find it again by number
	* even after the DOM shifts) and returns those elements plus the page's
	* readable text. Text and element count are capped so a huge page can't
	* blow the model's context.
	*/
	async snapshotPage(targetId) {
		const sessionId = await this.session(targetId);
		const firstRef = this.nextSnapshotRef;
		this.nextSnapshotRef += 250;
		const expr = `(() => {
      const sel = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=combobox],[role=textbox],[role=switch],[onclick],[contenteditable=""],[contenteditable=true]'
      const seen = new Set()
      const els = []
      for (const old of document.querySelectorAll('[data-yp-ref]')) old.removeAttribute('data-yp-ref')
      let ref = ${firstRef}
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue
        seen.add(el)
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        const st = getComputedStyle(el)
        if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue
        el.setAttribute('data-yp-ref', String(ref))
        const tag = el.tagName.toLowerCase()
        const sensitive = el.type === 'password' || /^(?:current-password|new-password|one-time-code)$/.test(el.getAttribute('autocomplete') || '')
        const raw = el.getAttribute('aria-label') || el.innerText || (!sensitive && el.value) || el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || ''
        const name = String(raw).replace(/\\s+/g, ' ').trim().slice(0, 160)
        const value = sensitive ? '[hidden]' : el.value !== undefined && el.value !== null ? String(el.value).slice(0, 100) : ''
        els.push({ ref, tag, role: el.getAttribute('role') || '', name, value })
        if (++ref >= ${firstRef + 250}) break
      }
      const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 8000)
      return JSON.stringify({ url: location.href, title: document.title, text, elements: els })
    })()`;
		const raw = (await this.call("Runtime.evaluate", {
			returnByValue: true,
			expression: expr
		}, sessionId)).result?.value;
		if (typeof raw !== "string") return {
			url: "",
			title: "",
			text: "",
			elements: []
		};
		return JSON.parse(raw);
	}
	/**
	* Resolve one snapshot ref to its live centre point, scrolling it into view
	* first (a ref off-screen at snapshot time is still clickable). Returns
	* undefined when the element is gone (the page changed since the snapshot).
	*/
	async refCenter(targetId, ref) {
		const sessionId = await this.session(targetId);
		const expr = `(() => {
      const el = document.querySelector('[data-yp-ref="' + ${JSON.stringify(String(ref))} + '"]')
      if (!el) return ''
      el.scrollIntoView({ block: 'center', inline: 'center' })
      const r = el.getBoundingClientRect()
      return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) })
    })()`;
		const raw = (await this.call("Runtime.evaluate", {
			returnByValue: true,
			expression: expr
		}, sessionId)).result?.value;
		if (typeof raw !== "string" || raw.length === 0) return void 0;
		return JSON.parse(raw);
	}
	async frame(targetId) {
		await this.ensure();
		const sessionId = await this.session(targetId);
		const [shot, metrics, nav] = await Promise.all([
			this.call("Page.captureScreenshot", {
				format: "jpeg",
				quality: 62
			}, sessionId),
			this.call("Page.getLayoutMetrics", {}, sessionId),
			this.call("Page.getNavigationHistory", {}, sessionId)
		]);
		const current = nav.entries[nav.currentIndex];
		return {
			data: shot.data,
			width: Math.round(metrics.cssVisualViewport?.clientWidth ?? VIEW_W),
			height: Math.round(metrics.cssVisualViewport?.clientHeight ?? VIEW_H),
			url: current?.url ?? "",
			title: current?.title ?? "",
			canBack: nav.currentIndex > 0,
			canForward: nav.currentIndex < nav.entries.length - 1
		};
	}
	async click(targetId, x, y, double) {
		await this.ensure();
		const sessionId = await this.session(targetId);
		const base = {
			x,
			y,
			button: "left",
			clickCount: double ? 2 : 1
		};
		await this.call("Input.dispatchMouseEvent", {
			type: "mousePressed",
			...base
		}, sessionId);
		await this.call("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			...base
		}, sessionId);
	}
	/** Press the left button (drag start / first half of a real click). */
	async mouseDown(targetId, x, y, clickCount) {
		await this.ensure();
		await this.call("Input.dispatchMouseEvent", {
			type: "mousePressed",
			x,
			y,
			button: "left",
			buttons: 1,
			clickCount
		}, await this.session(targetId));
	}
	/**
	* Move the pointer. `button` MUST be `none` on a move (it names the button
	* that CAUSED the event; a move has none) — sending `left` makes Chrome
	* ignore the drag, so text selection / slider captchas never register.
	* `buttons` is the held-state bitmask: 1 marks a live left-button drag,
	* 0 a plain hover (drives `:hover` styles, hover menus, tooltips).
	*/
	async mouseMove(targetId, x, y, buttons = 1) {
		await this.ensure();
		await this.call("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x,
			y,
			button: "none",
			buttons
		}, await this.session(targetId));
	}
	/**
	* Hover the pointer and report the effective CSS cursor under it, so the
	* panel can mirror the shape (text bar over inputs, hand over links). The
	* lookup runs in the page (`elementFromPoint` + computed style) — cheap, and
	* the only way: screencast frames never carry the cursor.
	* @returns a safe cursor keyword, `default` when unknown.
	*/
	async hoverAt(targetId, x, y) {
		const sessionId = await this.session(targetId);
		await this.call("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x,
			y,
			button: "none",
			buttons: 0
		}, sessionId);
		try {
			const value = (await this.call("Runtime.evaluate", {
				returnByValue: true,
				expression: `(() => {
          const el = document.elementFromPoint(${String(Math.round(x))}, ${String(Math.round(y))})
          if (!el) return 'default'
          let c = getComputedStyle(el).cursor
          if (c === 'auto') {
            const tag = el.tagName
            c = tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable ? 'text' : 'default'
          }
          return c
        })()`
			}, sessionId)).result?.value;
			return typeof value === "string" && SAFE_CURSORS.has(value) ? value : "default";
		} catch {
			return "default";
		}
	}
	/** Release the left button (drag end / second half of a click). */
	async mouseUp(targetId, x, y, clickCount) {
		await this.ensure();
		await this.call("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			x,
			y,
			button: "left",
			buttons: 0,
			clickCount
		}, await this.session(targetId));
	}
	async scroll(targetId, x, y, deltaX, deltaY) {
		await this.ensure();
		await this.call("Input.dispatchMouseEvent", {
			type: "mouseWheel",
			x,
			y,
			deltaX: Math.round(deltaX),
			deltaY: Math.round(deltaY)
		}, await this.session(targetId));
	}
	async typeText(targetId, text) {
		await this.ensure();
		await this.call("Input.insertText", { text }, await this.session(targetId));
	}
	/**
	* Evaluate an expression in a tab and return its JSON-serializable value.
	* The search provider uses it to read result HTML structure out of the page
	* (the snapshot op's element tagger is for interaction, not extraction).
	*/
	async evaluate(targetId, expression) {
		await this.ensure();
		return (await this.call("Runtime.evaluate", {
			returnByValue: true,
			awaitPromise: true,
			expression
		}, await this.session(targetId))).result?.value;
	}
	async key(targetId, name) {
		const spec = KEY_MAP[name];
		if (spec === void 0) throw new Error(`不支持的按键: ${name}`);
		await this.ensure();
		const sessionId = await this.session(targetId);
		const base = {
			key: name,
			code: spec.code,
			windowsVirtualKeyCode: spec.vk,
			nativeVirtualKeyCode: spec.vk
		};
		await this.call("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			...base
		}, sessionId);
		if (spec.text !== void 0) await this.call("Input.dispatchKeyEvent", {
			type: "char",
			text: spec.text,
			...base
		}, sessionId);
		await this.call("Input.dispatchKeyEvent", {
			type: "keyUp",
			...base
		}, sessionId);
	}
	/**
	* Broadcast one agent-driven action on the global agent channel. The panel
	* uses it to follow the tab the model is operating and to animate a cursor
	* at the action point. Silent when nothing is listening.
	*/
	notifyAgentActivity(event) {
		for (const listener of this.agentListeners) try {
			listener(event);
		} catch {}
	}
	/**
	* Subscribe to the global agent-activity channel (one panel connection).
	* @returns the unsubscribe disposer.
	*/
	subscribeAgent(listener) {
		this.agentListeners.add(listener);
		return () => {
			this.agentListeners.delete(listener);
		};
	}
	/**
	* Subscribe to a target's live stream: the first subscriber starts the
	* screencast (jpeg, viewport-capped — Chrome pushes a frame per visual
	* change and stays silent while idle), later ones share it. Emits an
	* initial nav event so the bar paints before the first frame.
	* @returns the unsubscribe disposer (the last one stops the screencast).
	*/
	async subscribe(targetId, listener) {
		await this.ensure();
		const sessionId = await this.session(targetId);
		let listeners = this.streams.get(targetId);
		if (listeners === void 0) {
			listeners = /* @__PURE__ */ new Set();
			this.streams.set(targetId, listeners);
		}
		listeners.add(listener);
		const pendingStop = this.stopTimers.get(targetId);
		if (pendingStop !== void 0) {
			clearTimeout(pendingStop);
			this.stopTimers.delete(targetId);
		}
		if (!this.casting.has(targetId)) {
			this.casting.add(targetId);
			try {
				await this.call("Page.startScreencast", {
					format: "jpeg",
					quality: 45,
					maxWidth: MAX_CAST_W,
					maxHeight: MAX_CAST_H,
					everyNthFrame: 1
				}, sessionId);
			} catch (err) {
				this.casting.delete(targetId);
				throw err;
			}
		}
		const { targetInfos } = await this.call("Target.getTargets");
		const info = targetInfos.find((row) => row.targetId === targetId);
		if (info !== void 0) this.navEventOf(targetId, info.url, info.title);
		this.frame(targetId).then((frame) => {
			listener({
				kind: "frame",
				data: frame.data,
				width: frame.width,
				height: frame.height
			});
		}).catch(() => void 0);
		return () => {
			const set = this.streams.get(targetId);
			if (set === void 0) return;
			set.delete(listener);
			if (set.size > 0) return;
			const timer = setTimeout(() => {
				this.stopTimers.delete(targetId);
				const current = this.streams.get(targetId);
				if (current !== void 0 && current.size > 0) return;
				this.streams.delete(targetId);
				if (this.casting.delete(targetId)) this.call("Page.stopScreencast", {}, sessionId).catch(() => void 0);
			}, 120);
			this.stopTimers.set(targetId, timer);
		};
	}
	teardown() {
		this.failAll(/* @__PURE__ */ new Error("浏览器已重启"));
		for (const [targetId] of this.streams) this.emit(targetId, { kind: "gone" });
		this.streams.clear();
		for (const [, timer] of this.stopTimers) clearTimeout(timer);
		this.stopTimers.clear();
		for (const [, p] of this.pendingFrame) clearTimeout(p.timer);
		this.pendingFrame.clear();
		this.lastFrameEmit.clear();
		this.casting.clear();
		try {
			this.ws?.close();
		} catch {}
		this.ws = void 0;
		if (this.proc !== void 0 && this.proc.exitCode === null) this.proc.kill();
		this.proc = void 0;
	}
	/** Kill the browser (plugin dispose / DSH shutdown). */
	dispose() {
		this.teardown();
	}
};
//#endregion
//#region src/browser-events.ts
/** Multiplex browser activity and target pictures without consuming extra HTTP slots. */
async function handleBrowserEvents(browser, ids, req, res) {
	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-store",
		connection: "keep-alive",
		"x-accel-buffering": "no"
	});
	res.write(": browser events open\n\n");
	let closed = false;
	let choked = false;
	const frames = /* @__PURE__ */ new Map();
	const unsubscribers = [];
	const push = (event) => {
		if (!res.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`)) choked = true;
	};
	const send = (event) => {
		if (closed) return;
		if (event.kind === "frame" && choked) {
			frames.set(event.id, event);
			return;
		}
		if (event.kind === "gone") frames.delete(event.id);
		push(event);
	};
	const heartbeat = setInterval(() => {
		if (!closed) res.write(": hb\n\n");
	}, 2e4);
	const close = () => {
		if (closed) return;
		closed = true;
		clearInterval(heartbeat);
		frames.clear();
		for (const unsubscribe of unsubscribers) unsubscribe();
	};
	res.once("close", close);
	req.once("aborted", close);
	res.on("drain", () => {
		choked = false;
		if (closed) return;
		for (const [id, frame] of frames) {
			frames.delete(id);
			push(frame);
			if (choked) break;
		}
	});
	unsubscribers.push(browser.subscribeAgent((event) => {
		if (!closed) push({
			kind: "agent",
			...event
		});
	}));
	for (const id of new Set(ids)) {
		if (closed) break;
		try {
			const unsubscribe = await browser.subscribe(id, (event) => {
				send({
					...event,
					id
				});
			});
			if (closed) unsubscribe();
			else unsubscribers.push(unsubscribe);
		} catch (error) {
			send({
				kind: "fail",
				id,
				error: error instanceof Error ? error.message : String(error)
			});
			send({
				kind: "gone",
				id
			});
		}
	}
}
//#endregion
//#region src/agent-browser.ts
/**
* The model-facing `browser` tool: lets an agent drive the SAME host headless
* browser the workbench panel shows, so a human can watch the agent operate.
*
* One tool, dispatched by `action`, because the actions share one contract —
* every call ends by returning a fresh page snapshot (address, numbered
* interactive elements, readable text) so the model always sees the result of
* what it just did. The numbered elements are the click/type targets: the
* model reads `[3] button "Sign in"` from one call and replies
* `action:"click", ref:3` on the next. Text is the workhorse for reading
* content (source on GitHub, docs); `screenshot` returns the pixels for
* looking at layout/UI, and rides an image block so a vision model sees it
* (a text-only model gets a placeholder — the tool never fails over it).
*
* Gated on `workbenchEnabled`: the tool appears in the model's toolset only
* while the workbench feature is on, and shares that feature's browser
* instance and its de-headlessed fingerprint (so real sites don't captcha it).
* @module @ypuddin-neko/ypuddin-dsh-tools/agent-browser
*/
const PAGE_ELEMENT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		ref: {
			type: "integer",
			required: true
		},
		tag: {
			type: "string",
			required: true
		},
		role: {
			type: "string",
			required: true
		},
		name: {
			type: "string",
			required: true
		},
		value: {
			type: "string",
			required: true
		}
	}
};
const IMAGE_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		attachmentId: {
			type: "string",
			required: true
		},
		mediaType: {
			type: "string",
			enum: [
				"image/png",
				"image/jpeg",
				"image/webp",
				"image/gif"
			],
			required: true
		},
		bytes: {
			type: "integer",
			required: true
		},
		width: {
			type: "integer",
			required: true
		},
		height: {
			type: "integer",
			required: true
		}
	}
};
/** Rebuild the durable attachment reference an image block carries. */
function imageRef(image) {
	return {
		attachmentId: AttachmentId(image.attachmentId),
		mediaType: image.mediaType,
		bytes: image.bytes,
		width: image.width,
		height: image.height
	};
}
/** One interactive element as the model reads it: `[3] button "Sign in" =«text»`. */
function elementLine(el) {
	const role = el.role.length > 0 ? ` ${el.role}` : "";
	const name = el.name.length > 0 ? ` "${el.name}"` : "";
	const value = el.value.length > 0 ? ` =«${el.value}»` : "";
	return `[${String(el.ref)}] ${el.tag}${role}${name}${value}`;
}
/** Project one action outcome into the model-facing content (text, plus image on a screenshot). */
function renderAction$1(value) {
	const parts = [`URL: ${value.url}`, `标题: ${value.title}`];
	if (value.note.length > 0) parts.push(`注意: ${value.note}`);
	parts.push("");
	parts.push(value.elements.length > 0 ? `可交互元素(用 ref 编号点击/输入):\n${value.elements.map(elementLine).join("\n")}` : "可交互元素: (无)");
	parts.push("");
	parts.push(value.text.length > 0 ? `页面文本:\n${value.text}` : "页面文本: (空)");
	const blocks = [{
		type: "text",
		text: parts.join("\n")
	}];
	if (value.image !== void 0) blocks.push({
		type: "image",
		attachment: imageRef(value.image)
	});
	return blocks;
}
const DESCRIPTION$1 = "驱动主机上的真实浏览器(无头运行,工作台面板可实时观看)访问网页、读取内容、查看 UI。每次调用都会返回当前页的快照:网址、标题、带编号的可交互元素清单、以及页面可读文本。用 action 选择动作:open 访问网址;snapshot 重新读取当前页;click 点击某个编号元素(ref);type 向某个编号元素输入文本(可 submit 回车);scroll 上下翻页;back/forward 前进后退;screenshot 截取当前视口图像(用于查看排版/UI,需要支持图片的模型才能看到图,否则只回文本)。读取网页资料(如 GitHub 源码)优先看返回的「页面文本」;需要点按钮/填表单时,先从元素清单挑 ref 再 click/type。";
/**
* Register the `browser` tool, gated live on `workbenchEnabled`, sharing the
* workbench's browser instance so the agent and the human see the same tabs.
* @param ctx - plugin context (injects `tools`; reads optional `attachments`).
* @param scope - toolbox settings scope (the gate).
* @param browser - the workbench's headless browser engine.
* @returns disposer tearing down the injection and any live registration.
*/
function installAgentBrowserTool(ctx, scope, browser) {
	const tabs = /* @__PURE__ */ new Map();
	const queues = /* @__PURE__ */ new Map();
	let lifetime = new AbortController();
	const ensureTab = async (owner, signal) => {
		const live = await browser.tabs();
		signal.throwIfAborted();
		let tab = tabs.get(owner);
		if (tab !== void 0 && !live.some((t) => t.id === tab)) {
			tabs.delete(owner);
			tab = void 0;
		}
		if (tab === void 0) {
			tab = (await browser.newTab()).id;
			tabs.set(owner, tab);
		}
		signal.throwIfAborted();
		await browser.setTabViewport(tab, 1280, 720);
		signal.throwIfAborted();
		return tab;
	};
	const definition = defineTool({
		name: "browser",
		description: DESCRIPTION$1,
		parameters: {
			action: {
				type: "string",
				required: true,
				enum: [
					"open",
					"snapshot",
					"click",
					"type",
					"scroll",
					"back",
					"forward",
					"screenshot"
				],
				description: "要执行的动作。"
			},
			url: {
				type: "string",
				description: "action=open 时要访问的网址(带或不带 http(s):// 均可)。"
			},
			ref: {
				type: "integer",
				description: "action=click/type 时的目标元素编号,来自上一次返回的元素清单。"
			},
			text: {
				type: "string",
				description: "action=type 时要输入的文本。"
			},
			submit: {
				type: "boolean",
				description: "action=type 时,输入后是否回车提交(默认否)。"
			},
			direction: {
				type: "string",
				enum: ["up", "down"],
				description: "action=scroll 时的方向(默认 down)。"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					action: {
						type: "string",
						required: true
					},
					url: {
						type: "string",
						required: true
					},
					title: {
						type: "string",
						required: true
					},
					elements: {
						type: "array",
						required: true,
						items: PAGE_ELEMENT_SCHEMA
					},
					text: {
						type: "string",
						required: true
					},
					note: {
						type: "string",
						required: true
					},
					image: IMAGE_SCHEMA
				}
			},
			render: (_args, value) => renderAction$1(value)
		},
		timeoutMs: 6e4,
		async execute(args, exec) {
			const owner = exec.agent?.id;
			if (typeof owner !== "string" || owner.length === 0) throw new Error("浏览器操作缺少会话身份");
			const signal = AbortSignal.any([exec.signal, lifetime.signal]);
			const check = () => {
				signal.throwIfAborted();
				if (!scope.get().workbenchEnabled || scope.get().agentBrowserEnabled === false) throw new Error("浏览器工具已关闭");
			};
			const run = async () => browser.withSignal(signal, async () => {
				check();
				const settle = (ms) => setTimeout$1(ms, void 0, { signal });
				const tab = await ensureTab(owner, signal);
				const note = "";
				browser.notifyAgentActivity({
					tabId: tab,
					action: args.action
				});
				switch (args.action) {
					case "open": {
						const raw = (args.url ?? "").trim();
						if (raw.length === 0) throw new Error("open 需要 url 参数");
						const url = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`;
						if (!["http:", "https:"].includes(new URL(url).protocol)) throw new Error("浏览器工具仅支持 http/https");
						await browser.navigate(tab, url);
						await settle(1200);
						break;
					}
					case "snapshot": break;
					case "click": {
						if (typeof args.ref !== "number") throw new Error("click 需要 ref 参数(元素编号)");
						const center = await browser.refCenter(tab, args.ref);
						if (center === void 0) throw new Error(`找不到编号 ${String(args.ref)} 的元素(页面可能已变化,请先 snapshot 重新获取编号)`);
						check();
						browser.notifyAgentActivity({
							tabId: tab,
							action: "click",
							x: center.x,
							y: center.y
						});
						await browser.click(tab, center.x, center.y, false);
						await settle(900);
						break;
					}
					case "type": {
						if (typeof args.ref !== "number") throw new Error("type 需要 ref 参数(元素编号)");
						if (typeof args.text !== "string") throw new Error("type 需要 text 参数");
						const center = await browser.refCenter(tab, args.ref);
						if (center === void 0) throw new Error(`找不到编号 ${String(args.ref)} 的元素(请先 snapshot 重新获取编号)`);
						check();
						browser.notifyAgentActivity({
							tabId: tab,
							action: "type",
							x: center.x,
							y: center.y
						});
						await browser.click(tab, center.x, center.y, false);
						check();
						await browser.typeText(tab, args.text);
						if (args.submit === true) {
							check();
							await browser.key(tab, "Enter");
							await settle(1200);
						} else await settle(300);
						break;
					}
					case "scroll":
						await browser.scroll(tab, 400, 300, 0, args.direction === "up" ? -700 : 700);
						await settle(400);
						break;
					case "back":
						await browser.history(tab, "back");
						await settle(1e3);
						break;
					case "forward":
						await browser.history(tab, "forward");
						await settle(1e3);
						break;
					case "screenshot": break;
					default: throw new Error(`未知 action: ${String(args.action)}`);
				}
				check();
				const snap = await browser.snapshotPage(tab);
				const value = {
					action: args.action,
					url: snap.url,
					title: snap.title,
					elements: snap.elements,
					text: snap.text,
					note
				};
				if (args.action === "screenshot") {
					const attachments = ctx.get("attachments");
					if (attachments === void 0) value.note = "截图不可用:未挂载附件服务。已返回页面文本快照。";
					else {
						const frame = await browser.frame(tab);
						check();
						const ref = await attachments.saveImage({
							data: Buffer$1.from(frame.data, "base64"),
							mediaType: "image/jpeg",
							name: "browser-screenshot.jpg"
						});
						value.image = {
							attachmentId: ref.attachmentId,
							mediaType: ref.mediaType,
							bytes: ref.bytes,
							width: ref.width,
							height: ref.height
						};
					}
				}
				check();
				return value;
			});
			const task = (queues.get(owner) ?? Promise.resolve()).catch(() => void 0).then(run);
			queues.set(owner, task);
			try {
				return await task;
			} finally {
				if (queues.get(owner) === task) queues.delete(owner);
			}
		},
		presentCall(args) {
			const detail = args.action === "open" && typeof args.url === "string" ? ` ${args.url}` : "";
			return {
				card: "generic",
				title: `浏览器 ${args.action}${detail}`,
				kind: "read"
			};
		}
	});
	const fiber = ctx.inject(["tools"], (toolCtx) => {
		toolCtx.effect(() => {
			let off;
			const sync = () => {
				const s = scope.get();
				const want = s.workbenchEnabled === true && s.agentBrowserEnabled !== false;
				if (want && off === void 0) off = toolCtx.tools.register(definition);
				else if (!want && off !== void 0) {
					lifetime.abort();
					lifetime = new AbortController();
					off();
					off = void 0;
				}
			};
			const unwatch = scope.watch(() => {
				sync();
			});
			sync();
			return () => {
				unwatch();
				off?.();
			};
		}, "ypuddin-dsh-tools: agent browser tool");
	});
	return () => {
		lifetime.abort();
		fiber.dispose?.();
	};
}
//#endregion
//#region src/job-identity.ts
/** Shell jobs use a short UUID in 0.2.1; retained logs also contain numeric ids. */
const SHELL_JOB_ID_SOURCE = "(?:bash|pwsh)-(?:[0-9a-f]{16}|[0-9]+)";
function isShellJobId(value) {
	return new RegExp(`^${SHELL_JOB_ID_SOURCE}$`).test(value);
}
//#endregion
//#region src/job-output.ts
/** Read native jobs without consuming the model's output cursor. */
async function readJobOutput(ctx, sessionId, id, callId) {
	if (!isShellJobId(id)) throw new Error("进程尚未取得后台任务编号");
	const records = (callId === void 0 ? void 0 : await sessionEvents(ctx, sessionId)) ?? [];
	const registered = records.findIndex((e) => e.type === "job/registered" && e.data?.jobId === id && e.data.owner === sessionId && e.data.toolCall?.callId === callId);
	const toolStart = records.findIndex((e) => e.type === "tool/call" && e.data?.callId === callId && ["bash", "pwsh"].includes(String(e.data?.name)));
	const start = toolStart >= 0 ? toolStart : registered;
	const toolResult = records.findIndex((e) => e.type === "tool/result" && toolResultOf(e.data)?.callId === callId);
	const resultIndex = toolResult >= 0 ? toolResult : registered;
	const matchesId = (data) => {
		const result = toolResultOf(data);
		return result !== void 0 && !result.isError && new RegExp(`\\b${id}\\b`).test(JSON.stringify(result.content));
	};
	if (callId !== void 0 && (start < 0 || resultIndex < start || registered < 0 && !matchesId(records[resultIndex]?.data))) throw new Error("该任务调用不属于当前会话");
	const shellCalls = new Set(records.filter((e) => e.type === "tool/call" && ["bash", "pwsh"].includes(String(e.data?.name))).map((e) => e.data?.callId));
	const nextInstance = records.findIndex((e, i) => i > resultIndex && e.type === "tool/result" && matchesId(e.data) && shellCalls.has(toolResultOf(e.data)?.callId));
	const history = callId === void 0 ? void 0 : records.slice(resultIndex, nextInstance < 0 ? void 0 : nextInstance);
	const jobs = ctx.get("jobs");
	if (jobs !== void 0) {
		let job;
		try {
			job = jobs.get(id, sessionId);
		} catch {}
		const exactInstance = callId === void 0 || nextInstance < 0 && typeof job?.startedAt === "number" && (registered >= 0 ? job.startedAt === records[registered]?.data?.startedAt : job.startedAt >= (records[start]?.time ?? Infinity) && job.startedAt <= (records[resultIndex]?.time ?? -Infinity));
		if (job !== void 0 && exactInstance) {
			if (job.owner !== sessionId) throw new Error("后台任务不属于当前会话");
			const output = jobs.readAt(id, 0, sessionId);
			return {
				text: (output.lossy ? "[早期输出已超出保留范围]\n" : "") + output.chunks.map((c) => c.text).join("").slice(-2e5),
				status: job.status,
				historical: false
			};
		}
	}
	const pieces = [];
	const calls = /* @__PURE__ */ new Set();
	const refers = (text) => new RegExp(`\\b${id}\\b`).test(text);
	for (const raw of history ?? await sessionEvents(ctx, sessionId)) {
		const ev = raw;
		const data = ev.data;
		if (!data) continue;
		if (ev.type === "tool/call" && data.name === "job_output" && typeof data.arguments === "string") try {
			const args = JSON.parse(data.arguments);
			if ((args.job_id ?? args.jobId) === id && typeof data.callId === "string") calls.add(data.callId);
		} catch {}
		if (ev.type === "tool/result") {
			const result = toolResultOf(data);
			if (result === void 0) continue;
			const text = result.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
			if (calls.has(result.callId) || refers(text)) pieces.push(text);
		}
		if (ev.type === "user/message" && Array.isArray(data.content)) {
			for (const block of data.content) if (block.type === "text" && typeof block.text === "string" && block.text.includes(`background job ${id} `)) pieces.push(block.text);
		}
	}
	if (pieces.length === 0) throw new Error("该会话没有可读取的任务记录，运行时输出可能已过期");
	return {
		text: pieces.join("\n\n").slice(-2e5),
		status: "历史记录（非完整实时输出）",
		historical: true
	};
}
//#endregion
//#region \0@oxc-project+runtime@0.144.0/helpers/esm/usingCtx.js
function _usingCtx() {
	var r = "function" == typeof SuppressedError ? SuppressedError : function(r, e) {
		var n = Error();
		return n.name = "SuppressedError", n.error = r, n.suppressed = e, n;
	}, e = {}, n = [];
	function using(r, e) {
		if (null != e) {
			if (Object(e) !== e) throw new TypeError("using declarations can only be used with objects, functions, null, or undefined.");
			if (r) var o = e[Symbol.asyncDispose || Symbol["for"]("Symbol.asyncDispose")];
			if (void 0 === o && (o = e[Symbol.dispose || Symbol["for"]("Symbol.dispose")], r)) var t = o;
			if ("function" != typeof o) throw new TypeError("Object is not disposable.");
			t && (o = function o() {
				try {
					t.call(e);
				} catch (r) {
					return Promise.reject(r);
				}
			}), n.push({
				v: e,
				d: o,
				a: r
			});
		} else r && n.push({
			d: e,
			a: r
		});
		return e;
	}
	return {
		e,
		u: using.bind(null, !1),
		a: using.bind(null, !0),
		d: function d() {
			var o, t = this.e, s = 0;
			function next() {
				for (; o = n.pop();) try {
					if (!o.a && 1 === s) return s = 0, n.push(o), Promise.resolve().then(next);
					if (o.d) {
						var r = o.d.call(o.v);
						if (o.a) return s |= 2, Promise.resolve(r).then(next, err);
					} else s |= 1;
				} catch (r) {
					return err(r);
				}
				if (1 === s) return t !== e ? Promise.reject(t) : Promise.resolve();
				if (t !== e) throw t;
			}
			function err(n) {
				return t = t !== e ? new r(n, t) : n, next();
			}
			return next();
		}
	};
}
//#endregion
//#region src/workbench.ts
/**
* 文件工作台 — the host half of the right-side file panel: a session-scoped
* file API over the current conversation's workspace. The browser half names
* only the SESSION (same contract as the git route); this handler resolves the
* workspace directory authoritatively from the session header, and every
* operation is then confined to that directory.
*
* Study credit: the feature is the trimmed core of omdsh-dev/DSH-better-sidebar
* (MIT) — explorer tree, text editing, image preview — rebuilt small for this
* toolbox: no terminal, no embedded browser, no office/PDF viewers, no service
* registry. Its containment and atomicity rules are kept:
*
*  - Relative paths are validated segment-wise (absolute forms, empty
*    segments, `.` and `..` refused), joined under the workspace root, and
*    double-checked with a normalized prefix test. Containment is lexical —
*    a symlinked directory inside the workspace can point outside; the panel
*    serves the workspace's owner (local/allowlisted tier), matching
*    better-sidebar's trust model.
*  - Writes stream to a uniquely named temp sibling and rename into place, so
*    an aborted save never leaves a torn file.
*  - Reads are size-capped and typed: UTF-8 text, base64 image preview, or a
*    refusal for binaries/oversize — the route never streams unbounded bytes.
*  - Deleting a directory requires the explicit `recursive` flag (the UI asks
*    first); deleting a symlink removes the link itself, never its target.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/workbench
*/
/** Web route the file panel talks to. */
const WORKBENCH_ROUTE_PATH = "/ypuddin/workbench";
/** Row cap of one listed level (extra rows flag `truncated`). */
const MAX_LIST_ENTRIES = 500;
/** Largest text file the editor opens / saves. */
const MAX_TEXT_BYTES = 1048576;
/** Largest image the preview inlines (base64 data URL). */
const MAX_IMAGE_BYTES = 5242880;
/** Largest upload (decoded bytes). */
const MAX_UPLOAD_BYTES = 20971520;
/** Largest download (streamed raw). */
const MAX_DOWNLOAD_BYTES = 209715200;
/** Request body cap for this route: a base64 upload of {@link MAX_UPLOAD_BYTES} plus JSON overhead. */
const MAX_WORKBENCH_BODY_BYTES = 31457280;
/** Name search bounds: breadth-first, shallow-first, time- and volume-capped. */
const SEARCH_MAX_DEPTH = 8;
const SEARCH_MAX_VISITED = 2e4;
const SEARCH_MAX_RESULTS = 100;
const SEARCH_TIME_BUDGET_MS = 2e3;
/** Directories a name search never descends into (dependency/VCS noise). */
const SEARCH_SKIP_DIRS = /* @__PURE__ */ new Set([
	".git",
	"node_modules",
	".pnpm"
]);
/** Image extensions the panel previews inline. */
const IMAGE_MIME = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".bmp": "image/bmp",
	".ico": "image/x-icon",
	".avif": "image/avif"
};
/** Extensions the GET serve route types beyond images (everything else is octet-stream). */
const SERVE_MIME = {
	...IMAGE_MIME,
	".pdf": "application/pdf",
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
	".m4v": "video/x-m4v",
	".mkv": "video/x-matroska",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".m4a": "audio/mp4",
	".flac": "audio/flac",
	".ogg": "audio/ogg"
};
/** Content-search bounds (over the same walk as the name search). */
const GREP_MAX_FILE_BYTES = 524288;
const GREP_MAX_FILES = 1500;
const GREP_MAX_RESULTS = 200;
const GREP_MAX_PER_FILE = 20;
const GREP_TIME_BUDGET_MS = 3e3;
/**
* Whether `target` lies under `base` (or equals it), tolerant of separator
* style (better-sidebar's `isWithin`, case-folded on Windows).
*/
function isWithinRoot(base, target) {
	const norm = (value) => value.replace(/[\\/]+/g, "/").replace(/\/$/, "");
	let b = norm(base);
	let t = norm(target);
	if (process.platform === "win32") {
		b = b.toLowerCase();
		t = t.toLowerCase();
	}
	return t === b || t.startsWith(`${b}/`);
}
/**
* Resolve one browser-supplied workspace-relative path to an absolute path
* under `root`, or throw. `''` and `'.'` name the root itself.
* @param root - the session workspace directory (absolute).
* @param rel - the relative path from the request body.
* @returns the validated absolute path.
*/
function resolveRelPath(root, rel) {
	if (typeof rel !== "string" || rel.length > 2048 || rel.includes("\0")) throw new Error("非法路径");
	if (rel === "" || rel === ".") return root;
	const segments = rel.split(/[\\/]/);
	if (segments.some((part) => part === "" || part === "." || part === "..")) throw new Error("路径必须是工作区内的相对路径");
	const target = join(root, ...segments);
	if (!isWithinRoot(root, target)) throw new Error("路径越出工作区");
	return target;
}
/**
* List one directory level: dirs first, case-insensitive, capped. Every row is
* stat'ed once (bounded concurrency) for size/mtime; the same stat resolves a
* symlink's TARGET kind, and its failure marks the link broken.
*/
async function listLevel(path) {
	const dirents = await readdir(path, { withFileTypes: true });
	const rows = [];
	let truncated = false;
	for (const dirent of dirents) {
		if (rows.length >= MAX_LIST_ENTRIES) {
			truncated = true;
			break;
		}
		rows.push({
			name: dirent.name,
			dir: dirent.isDirectory(),
			hidden: dirent.name.startsWith("."),
			symlink: dirent.isSymbolicLink(),
			broken: false
		});
	}
	for (let at = 0; at < rows.length; at += 64) await Promise.all(rows.slice(at, at + 64).map(async (row) => {
		try {
			const info = await stat(join(path, row.name));
			row.dir = info.isDirectory();
			row.mtime = Math.round(info.mtimeMs);
			if (!row.dir) row.size = info.size;
		} catch {
			if (row.symlink) {
				row.broken = true;
				row.dir = false;
			}
		}
	}));
	rows.sort((a, b) => a.dir !== b.dir ? a.dir ? -1 : 1 : a.name.localeCompare(b.name, void 0, { sensitivity: "base" }));
	return {
		entries: rows,
		truncated
	};
}
/**
* Content search: the same bounded walk as the name search, reading each
* candidate file (UTF-8, size-capped, NUL-bearing binaries skipped) and
* scanning lines case-insensitively.
*/
async function searchContent(root, query) {
	const needle = query.toLowerCase();
	const results = [];
	const queue = [""];
	const deadline = Date.now() + GREP_TIME_BUDGET_MS;
	let scanned = 0;
	let truncated = false;
	while (queue.length > 0) {
		const rel = queue.shift();
		if (Date.now() > deadline) {
			truncated = true;
			break;
		}
		let dirents;
		try {
			dirents = await readdir(rel === "" ? root : join(root, rel), { withFileTypes: true });
		} catch {
			continue;
		}
		for (const dirent of dirents) {
			const childRel = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
			if (dirent.isDirectory() && !dirent.isSymbolicLink()) {
				if (!SEARCH_SKIP_DIRS.has(dirent.name) && childRel.split("/").length < SEARCH_MAX_DEPTH) queue.push(childRel);
				continue;
			}
			if (!dirent.isFile()) continue;
			if (scanned >= GREP_MAX_FILES || Date.now() > deadline) {
				truncated = true;
				break;
			}
			scanned++;
			let bytes;
			try {
				if ((await stat(join(root, childRel))).size > GREP_MAX_FILE_BYTES) continue;
				bytes = await readFile(join(root, childRel));
			} catch {
				continue;
			}
			if (bytes.subarray(0, 8192).includes(0)) continue;
			const lines = bytes.toString("utf8").split("\n");
			let inFile = 0;
			for (let at = 0; at < lines.length; at++) {
				if (!lines[at].toLowerCase().includes(needle)) continue;
				results.push({
					rel: childRel,
					line: at + 1,
					text: lines[at].trim().slice(0, 160)
				});
				if (++inFile >= GREP_MAX_PER_FILE) break;
				if (results.length >= GREP_MAX_RESULTS) return {
					results,
					truncated: true
				};
			}
		}
	}
	return {
		results,
		truncated
	};
}
/**
* On-demand client chunks: heavyweight pure-JS libraries served straight from
* this plugin's own node_modules at runtime (production dependencies resolved through
* the installed tree), so they never bloat the main client bundle — the
* better-sidebar lazy-chunk approach. Resolution is lazy and cached; a missing
* package answers 404 with a readable reason instead of crashing the route.
*/
const CHUNKS = { mermaid: "mermaid/dist/mermaid.min.js" };
const chunkPaths = /* @__PURE__ */ new Map();
const requireFromHere = createRequire(import.meta.url);
function chunkPath(name) {
	if (!chunkPaths.has(name)) {
		const spec = CHUNKS[name];
		if (spec === void 0) chunkPaths.set(name, void 0);
		else try {
			chunkPaths.set(name, requireFromHere.resolve(spec));
		} catch {
			chunkPaths.set(name, void 0);
		}
	}
	return chunkPaths.get(name);
}
/** Serve one chunk (immutable per plugin version — cacheable for a day). */
async function handleChunk(name, res) {
	const path = chunkPath(name);
	if (path === void 0) {
		respondJson(res, 404, { error: `chunk ${name} 不可用(插件依赖未安装)` });
		return;
	}
	const info = await stat(path);
	res.writeHead(200, {
		"content-type": "text/javascript; charset=utf-8",
		"content-length": info.size,
		"x-content-type-options": "nosniff",
		"cache-control": "private, max-age=86400"
	});
	const stream = createReadStream(path);
	stream.on("error", () => {
		res.destroy();
	});
	stream.pipe(res);
}
/**
* Extract a CSP `frame-ancestors` source list, or undefined when absent/empty.
* (Adapted from omdsh-dev/DSH-better-sidebar, MIT.)
*/
function extractFrameAncestors(csp) {
	if (csp === null) return void 0;
	for (const directive of csp.split(";")) {
		const parts = directive.trim().split(/\s+/);
		if (parts[0] === "frame-ancestors") {
			const sources = parts.slice(1).filter((source) => source.length > 0);
			return sources.length === 0 ? void 0 : sources;
		}
	}
}
/**
* Decide whether a site's iframe-refusal headers forbid embedding here.
* X-Frame-Options `deny`/`sameorigin` always forbid; a `frame-ancestors`
* list forbids unless it is exactly `*` (our origin is never in a specific
* allow list). These are the same signals the browser itself enforces.
*/
function forbidsEmbedding(xFrameOptions, frameAncestors) {
	if (xFrameOptions !== void 0) {
		const value = xFrameOptions.toLowerCase();
		if (value.includes("deny") || value.includes("sameorigin")) return true;
	}
	if (frameAncestors !== void 0) return !(frameAncestors.length === 1 && frameAncestors[0] === "*");
	return false;
}
/**
* Probe a URL's iframe-refusal headers so the browser tab can show a reason
* panel instead of a blank frame. HEAD (falling back to GET on 405/501),
* http(s) only, non-loopback only, hard timeout, behind the same trust gate.
*/
async function probeEmbeddable(url) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error("非法网址");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("仅支持 http/https");
	const host = parsed.hostname;
	if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost")) throw new Error("不探测本机地址");
	const controller = new AbortController();
	const timer = setTimeout(() => {
		controller.abort();
	}, 8e3);
	try {
		let response = await fetch(parsed, {
			method: "HEAD",
			redirect: "follow",
			signal: controller.signal
		});
		if (response.status === 405 || response.status === 501) response = await fetch(parsed, {
			method: "GET",
			redirect: "follow",
			signal: controller.signal
		});
		return {
			reachable: true,
			forbidden: forbidsEmbedding(response.headers.get("x-frame-options") ?? void 0, extractFrameAncestors(response.headers.get("content-security-policy"))),
			status: response.status,
			finalUrl: response.url
		};
	} catch {
		return { reachable: false };
	} finally {
		clearTimeout(timer);
	}
}
/** Largest proxied document (a very large HTML page is still bounded). */
const MAX_PROXY_BYTES = 12582912;
/** Proxy fetch deadline. */
const PROXY_TIMEOUT_MS = 15e3;
/**
* SSRF guard for the reverse proxy: refuse loopback and literal private /
* link-local / unique-local IPs so the "browser" cannot be turned into an
* internal port scanner. A hostname that is a DOMAIN is allowed (the route
* already sits behind the local/allowlisted trust tier — the same audience
* that can open a shell); only obvious internal *literals* are blocked. Not a
* DNS-rebinding defense (Node fetch hides the resolved address), which the
* trust tier makes an acceptable residual, matching the browser tab's own
* loopback refusal.
*/
function isBlockedProxyHost(hostname) {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "0.0.0.0") return true;
	if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (v4 !== null) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		if (a === 127 || a === 10 || a === 0) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 169 && b === 254) return true;
	}
	return false;
}
/** HTML-escape a URL for safe interpolation into an attribute. */
function escapeAttr(value) {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
/**
* The in-frame runtime injected into every proxied page. A `<base>` makes the
* page's own relative resources resolve to the REAL origin (the browser loads
* CSS/JS/images/fonts straight from the site — those carry no X-Frame-Options,
* so they render). This script keeps SAME-SITE navigation inside the proxy:
* plain link clicks and GET form submits are rewritten to the proxy endpoint
* (the frame's real document origin stays ours, so `location` is relative to
* us, while `document.baseURI` is the real page — the URL math below relies on
* exactly that split). Cross-page JS fetch/XHR to the real origin still fails
* CORS — server-rendered pages (docs, wikis, news, search results) work; heavy
* single-page apps may not, which is the documented trade-off.
* @param proxyPath - the proxy endpoint path (`/ypuddin/workbench?op=proxy&url=`).
*/
function proxyRuntime(proxyPath) {
	return `<script>(function(){
  var P=${JSON.stringify(proxyPath)};
  function wrap(u){try{return P+encodeURIComponent(new URL(u,document.baseURI).href);}catch(e){return u;}}
  function nav(u){try{var a=new URL(u,document.baseURI);if(a.protocol!=='http:'&&a.protocol!=='https:')return false;location.href=wrap(a.href);return true;}catch(e){return false;}}
  document.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var n=e.target;while(n&&n.nodeName!=='A')n=n.parentNode;
    if(!n)return;var h=n.getAttribute('href');
    if(!h||h.charAt(0)==='#'||h.lastIndexOf('javascript:',0)===0)return;
    var t=n.getAttribute('target');if(t&&t!=='_self')return;
    if(nav(h))e.preventDefault();
  },true);
  document.addEventListener('submit',function(e){
    var f=e.target;if(!f||(f.method||'get').toLowerCase()!=='get'||!f.action)return;
    try{var u=new URL(f.action,document.baseURI);
      for(var i=0;i<f.elements.length;i++){var el=f.elements[i];if(el.name&&!el.disabled)u.searchParams.set(el.name,el.value);}
      e.preventDefault();location.href=wrap(u.href);}catch(_){}
  },true);
})();<\/script>`;
}
/**
* Reverse-proxy one page so the iframe can display sites that refuse framing.
* The iframe loads THIS same-origin endpoint (no X-Frame-Options of ours), the
* host fetches the target HTML, strips any framing/CSP `<meta>` and injects a
* `<base href>` + the {@link proxyRuntime}. Only `text/html` is proxied — any
* other content type redirects the frame to the real URL (a direct download /
* media file has no framing constraint). SSRF-guarded, size- and time-bounded,
* and it never forwards the site's Set-Cookie into our origin.
*/
async function handleProxy(rawUrl, res) {
	let parsed;
	try {
		parsed = new URL(rawUrl);
	} catch {
		respondJson(res, 400, { error: "非法网址" });
		return;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		respondJson(res, 400, { error: "仅支持 http/https" });
		return;
	}
	if (isBlockedProxyHost(parsed.hostname)) {
		respondJson(res, 403, { error: "拒绝代理本机 / 内网地址" });
		return;
	}
	const controller = new AbortController();
	const timer = setTimeout(() => {
		controller.abort();
	}, PROXY_TIMEOUT_MS);
	try {
		const upstream = await fetch(parsed, {
			redirect: "follow",
			signal: controller.signal,
			headers: {
				"user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36",
				accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
				"accept-language": "zh-CN,zh;q=0.9,en;q=0.8"
			}
		});
		const type = upstream.headers.get("content-type") ?? "";
		const finalUrl = upstream.url.length > 0 ? upstream.url : parsed.href;
		if (isBlockedProxyHost(new URL(finalUrl).hostname)) {
			respondJson(res, 403, { error: "重定向到了内网地址" });
			return;
		}
		if (!type.toLowerCase().includes("text/html")) {
			res.writeHead(302, { location: finalUrl });
			res.end();
			return;
		}
		const buf = Buffer.from(await upstream.arrayBuffer());
		if (buf.length > MAX_PROXY_BYTES) {
			respondJson(res, 413, { error: "页面过大,无法代理" });
			return;
		}
		let html = buf.toString("utf8");
		html = html.replace(/<meta[^>]+http-equiv=["']?(content-security-policy|x-frame-options)["']?[^>]*>/gi, "");
		const inject = `<base href="${escapeAttr(finalUrl)}">${proxyRuntime(`${WORKBENCH_ROUTE_PATH}?op=proxy&url=`)}`;
		if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (match) => match + inject);
		else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (match) => match + inject);
		else html = inject + html;
		res.writeHead(200, {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"referrer-policy": "no-referrer",
			"content-security-policy": "sandbox allow-scripts",
			"x-content-type-options": "nosniff"
		});
		res.end(html);
	} catch {
		res.writeHead(502, { "content-type": "text/html; charset=utf-8" });
		res.end("<!doctype html><meta charset=\"utf-8\"><body style=\"font:14px system-ui;padding:24px;color:#e5534b\">无法加载该网页(超时或网络错误)。</body>");
	} finally {
		clearTimeout(timer);
	}
}
/**
* GET serve: raw file bytes for iframe/video/audio/img consumers that cannot
* send PUT bodies. Same trust gate and path validation as every PUT op; HTML
* and SVG answers carry a sandboxing CSP so served documents run in an opaque,
* no-same-origin context; Range requests stream 206 slices (video seeking).
*/
async function handleServe(ctx, req, res) {
	const url = new URL(req.url ?? "/", "http://localhost");
	const sessionId = url.searchParams.get("sessionId") ?? "";
	const rel = url.searchParams.get("rel") ?? "";
	if (sessionId.length === 0 || sessionId.length > 200) {
		respondJson(res, 400, { error: "sessionId 缺失" });
		return;
	}
	const root = await resolveSessionCwd(ctx, sessionId);
	if (root === void 0) {
		respondJson(res, 404, { error: "会话没有工作区" });
		return;
	}
	if (url.searchParams.has("expectedRoot") && url.searchParams.get("expectedRoot") !== root) throw new Error("会话工作目录已变化，请重新打开文件");
	const path = resolveRelPath(root, rel);
	if (path === root) {
		respondJson(res, 400, { error: "缺少文件路径" });
		return;
	}
	const info = await stat(path);
	if (info.isDirectory()) {
		respondJson(res, 400, { error: "目标是目录" });
		return;
	}
	if (info.size > MAX_DOWNLOAD_BYTES) {
		respondJson(res, 400, { error: "文件超过上限" });
		return;
	}
	const ext = extname(path).toLowerCase();
	const headers = {
		"content-type": SERVE_MIME[ext] ?? "application/octet-stream",
		"x-content-type-options": "nosniff",
		"cache-control": "no-store",
		"accept-ranges": "bytes"
	};
	if (ext === ".html" || ext === ".htm" || ext === ".svg") headers["content-security-policy"] = "sandbox allow-scripts";
	const range = typeof req.headers.range === "string" ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null;
	let start = 0;
	let end = info.size - 1;
	let status = 200;
	if (range !== null && (range[1].length > 0 || range[2].length > 0)) {
		if (range[1].length > 0) {
			start = Number(range[1]);
			if (range[2].length > 0) end = Math.min(Number(range[2]), info.size - 1);
		} else start = Math.max(0, info.size - Number(range[2]));
		if (start > end || start >= info.size) {
			res.writeHead(416, { "content-range": `bytes */${String(info.size)}` });
			res.end();
			return;
		}
		status = 206;
		headers["content-range"] = `bytes ${String(start)}-${String(end)}/${String(info.size)}`;
	}
	headers["content-length"] = end - start + 1;
	res.writeHead(status, headers);
	const stream = createReadStream(path, {
		start,
		end
	});
	stream.on("error", () => {
		res.destroy();
	});
	stream.pipe(res);
}
/**
* Breadth-first name search under the workspace root: shallow hits first,
* `.git`/`node_modules` and symlinked directories never entered, bounded by
* depth, visit count, result count, and wall-clock.
*/
async function searchNames(root, query) {
	const needle = query.toLowerCase();
	const results = [];
	const queue = [""];
	const deadline = Date.now() + SEARCH_TIME_BUDGET_MS;
	let visited = 0;
	let truncated = false;
	while (queue.length > 0) {
		const rel = queue.shift();
		if (Date.now() > deadline || visited >= SEARCH_MAX_VISITED) {
			truncated = true;
			break;
		}
		let dirents;
		try {
			dirents = await readdir(rel === "" ? root : join(root, rel), { withFileTypes: true });
		} catch {
			continue;
		}
		for (const dirent of dirents) {
			visited++;
			const childRel = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
			const isDir = dirent.isDirectory() && !dirent.isSymbolicLink();
			if (dirent.name.toLowerCase().includes(needle)) {
				results.push({
					rel: childRel,
					dir: isDir
				});
				if (results.length >= SEARCH_MAX_RESULTS) return {
					results,
					truncated: true
				};
			}
			if (isDir && !SEARCH_SKIP_DIRS.has(dirent.name) && childRel.split("/").length < SEARCH_MAX_DEPTH) queue.push(childRel);
		}
	}
	return {
		results,
		truncated
	};
}
/**
* Read one file for the panel: inline text (UTF-8, size-capped), an image
* data URL, or a typed refusal (`binary` / `too-large`) with the size.
*/
async function readEntry(path) {
	const info = await stat(path);
	if (info.isDirectory()) throw new Error("目标是目录");
	const mime = IMAGE_MIME[extname(path).toLowerCase()];
	if (mime !== void 0) {
		if (info.size > MAX_IMAGE_BYTES) return {
			kind: "too-large",
			size: info.size
		};
		return {
			kind: "image",
			dataUrl: `data:${mime};base64,${(await readFile(path)).toString("base64")}`,
			size: info.size
		};
	}
	if (info.size > MAX_TEXT_BYTES) return {
		kind: "too-large",
		size: info.size
	};
	const bytes = await readFile(path);
	try {
		const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		if (content.includes("\0")) return {
			kind: "binary",
			size: info.size
		};
		return {
			kind: "text",
			content,
			size: info.size
		};
	} catch {
		return {
			kind: "binary",
			size: info.size
		};
	}
}
/** Atomic write: a unique temp sibling receives the bytes, then renames over the target. */
async function writeBytes(path, bytes, createMode) {
	const before = await lstat(path).catch((error) => {
		if (error.code === "ENOENT") return void 0;
		throw error;
	});
	if (before?.isSymbolicLink()) throw new Error("不能覆盖符号链接，请打开目标文件后保存");
	if (before !== void 0 && !before.isFile()) throw new Error("目标不是普通文件");
	const tmp = join(dirname(path), `.${basename(path)}.yp-save-${randomUUID()}.tmp`);
	try {
		await writeFile(tmp, bytes, {
			flag: "wx",
			mode: before === void 0 ? createMode : 384
		});
		if (before !== void 0) await chmod(tmp, before.mode & 511);
		const current = await lstat(path).catch((error) => {
			if (error.code === "ENOENT") return void 0;
			throw error;
		});
		if (current?.isSymbolicLink() || current?.ino !== before?.ino || current?.dev !== before?.dev || current?.mtimeMs !== before?.mtimeMs || current?.mode !== before?.mode) throw new Error("保存期间文件已被修改，请重新读取后保存");
		await rename(tmp, path);
	} catch (err) {
		await rm(tmp, { force: true }).catch(() => void 0);
		throw err;
	}
	return { size: bytes.length };
}
/** Atomic editor save (UTF-8, size-capped). */
async function writeEntry(path, content) {
	const bytes = Buffer.from(content, "utf8");
	if (bytes.length > MAX_TEXT_BYTES) throw new Error(`文件超过 ${String(MAX_TEXT_BYTES / 1024)}KB 上限`);
	return writeBytes(path, bytes, 420);
}
/**
* 读一个会话的事件序列:活会话走内存(`snapshotEvents` —— 0.1.6 的句柄化会话不再
* 暴露 `.events`;它在 core 里标了 deprecated 但"既有调用暂不迁移",仍是活内存的唯一
* 读口),冷会话走持久化重放(`readSession`)。
*/
async function sessionEvents(ctx, sessionId) {
	try {
		const attached = ctx.get("sessions")?.get(sessionId);
		const live = attached?.snapshotEvents?.() ?? attached?.events;
		if (Array.isArray(live)) return live;
	} catch {}
	const query = ctx.get("sessionQuery");
	try {
		const snapshot = await query?.readSession(sessionId);
		return Array.isArray(snapshot?.events) ? snapshot.events : [];
	} catch {}
	return [];
}
/**
* The registry scope tool presenters resolve in — mirroring the api proxy's
* own rule: a live agent is that scope itself (its chain passes through its
* preset), a cold session uses its preset's standing key, and anything
* unresolvable falls back to the global layer (presenters are pure display;
* a miss degrades to "no view", never to an error).
*/
async function presenterScope(ctx, sessionId, agentPreset) {
	const empty = (key) => ({
		key,
		[Symbol.asyncDispose]: async () => {}
	});
	try {
		const live = ctx.get("agents")?.get(sessionId);
		if (live !== void 0) return empty(live);
	} catch {}
	const presets = ctx.get("agentPresets");
	if (presets === void 0) return empty();
	try {
		return await presets.acquireScope(typeof agentPreset === "string" ? agentPreset : void 0);
	} catch {
		return empty();
	}
}
/** Paths a mutation view reports — DSH's own deliverables vocabulary: a diff
* card, or a generic card whose kind is `edit`. Every other card produced
* nothing to open (reads look, deletes remove, terminals run). Call views
* carry `locations`; result views (DiffResultView) carry only `diffs`, so
* both lists are read. */
function viewLocations(view) {
	if (view === null || typeof view !== "object") return [];
	const v = view;
	if (!(v.card === "diff" || v.card === "generic" && v.kind === "edit")) return [];
	const paths = [];
	const collect = (list) => {
		if (!Array.isArray(list)) return;
		for (const entry of list) if (entry !== null && typeof entry === "object" && typeof entry.path === "string") paths.push(entry.path);
	};
	collect(v.locations);
	collect(v.diffs);
	return paths;
}
function workspaceRelativeFile(root, path) {
	const rel = relative(root, path);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
	return rel.split(sep).join("/");
}
/**
* List every file the session's tool calls produced, by replaying the
* session's own event log through DSH's presenter registry (`ctx.tools`) —
* the SAME derivation the conversation's per-turn「产物」footer uses, so any
* mutation tool that declares its writes (fs write/edit, str_replace_editor,
* future ones) joins without this plugin naming it. Errored results are
* skipped; presenters resolve in the global registry layer (preset-scoped
* custom tools simply do not count). Events come from the live session when
* attached, else from cold persistence.
*/
async function listDeliverables(ctx, sessionId, root) {
	try {
		var _usingCtx$1 = _usingCtx();
		const events = await sessionEvents(ctx, sessionId);
		let agentPreset;
		try {
			agentPreset = (ctx.get("sessions")?.get(sessionId))?.header?.agentPreset;
		} catch {}
		if (agentPreset === void 0) {
			const query = ctx.get("sessionQuery");
			try {
				agentPreset = (await query?.readSession(sessionId))?.session?.agentPreset;
			} catch {}
		}
		if (events.length === 0) return { items: [] };
		const tools = ctx.get("tools");
		if (tools === void 0) return { items: [] };
		const scope = _usingCtx$1.a(await presenterScope(ctx, sessionId, agentPreset)).key;
		const calls = /* @__PURE__ */ new Map();
		let remoteHost = false;
		let directory = await resolveSessionCwd(ctx, sessionId, true) ?? root;
		const byPath = /* @__PURE__ */ new Map();
		for (const raw of events) {
			if (raw === null || typeof raw !== "object" || typeof raw.data !== "object" || raw.data === null) continue;
			if (raw.type === "workspace-root/change") {
				const { cwd, host } = raw.data;
				remoteHost = host !== void 0;
				if (typeof cwd === "string" && isAbsolute(cwd)) directory = cwd;
				continue;
			}
			if (raw.type === "tool/call") {
				if (remoteHost) continue;
				const data = raw.data;
				if (typeof data.callId !== "string" || typeof data.name !== "string" || typeof data.arguments !== "string") continue;
				try {
					calls.set(data.callId, {
						name: data.name,
						args: JSON.parse(data.arguments),
						directory
					});
				} catch {}
				continue;
			}
			if (raw.type !== "tool/result") continue;
			const data = raw.data;
			const block = toolResultOf(raw.data);
			if (block === void 0 || block.isError) continue;
			const callId = block.callId;
			const call = calls.get(callId);
			if (call === void 0) continue;
			const def = tools.get(call.name, scope);
			if (def === void 0) continue;
			const paths = /* @__PURE__ */ new Set();
			try {
				for (const path of viewLocations(def.presentResult?.(call.args, {
					content: block.content,
					isError: false,
					...data.meta === void 0 ? {} : { meta: data.meta }
				}))) paths.add(path);
			} catch {}
			try {
				for (const path of viewLocations(def.presentCall?.(call.args))) paths.add(path);
			} catch {}
			for (const reported of paths) {
				const path = resolve(call.directory, reported);
				const seq = typeof raw.seq === "number" ? raw.seq : 0;
				const time = typeof raw.time === "number" ? raw.time : null;
				const entry = byPath.get(path);
				if (entry === void 0) byPath.set(path, {
					count: 1,
					lastSeq: seq,
					lastTime: time
				});
				else {
					entry.count += 1;
					if (seq >= entry.lastSeq) {
						entry.lastSeq = seq;
						entry.lastTime = time;
					}
				}
			}
		}
		const items = [];
		for (const [path, entry] of byPath) {
			let exists = false;
			try {
				await stat(path);
				exists = true;
			} catch {}
			items.push({
				path,
				rel: workspaceRelativeFile(root, path),
				count: entry.count,
				lastSeq: entry.lastSeq,
				lastTime: entry.lastTime,
				exists
			});
		}
		items.sort((a, b) => b.lastSeq - a.lastSeq);
		return { items: items.slice(0, MAX_LIST_ENTRIES) };
	} catch (_) {
		_usingCtx$1.e = _;
	} finally {
		await _usingCtx$1.d();
	}
}
/**
* Serve the workbench route. Every request is a PUT `{ op, sessionId, ... }`:
* `list` (one tree level), `read`, `write`, `create` (file or directory),
* `rename`, `remove`. The workspace directory is resolved host-side from the
* session's own header — never from the browser. Local/allowlisted tiers only;
* 404 while the feature is disabled.
*/
async function handleWorkbenchRoute(ctx, req, res, scope, browser) {
	if (scope.get().workbenchEnabled !== true) {
		respondJson(res, 404, { error: "workbench disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	if (req.method === "GET") {
		try {
			const url = new URL(req.url ?? "/", "http://localhost");
			if (url.searchParams.get("op") === "chunk") {
				await handleChunk(url.searchParams.get("name") ?? "", res);
				return;
			}
			if (url.searchParams.get("op") === "proxy") {
				await handleProxy(url.searchParams.get("url") ?? "", res);
				return;
			}
			if (url.searchParams.get("op") === "browserStream") {
				await handleBrowserStream(browser, url.searchParams.get("id") ?? "", req, res);
				return;
			}
			if (url.searchParams.get("op") === "agentStream") {
				handleAgentStream(browser, req, res);
				return;
			}
			if (url.searchParams.get("op") === "browserEvents") {
				await handleBrowserEvents(browser, url.searchParams.getAll("id"), req, res);
				return;
			}
			await handleServe(ctx, req, res);
		} catch (err) {
			respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		return;
	}
	if (req.method !== "PUT") {
		res.writeHead(405, { allow: "GET, PUT" });
		res.end();
		return;
	}
	try {
		const body = JSON.parse(await readBody(req, MAX_WORKBENCH_BODY_BYTES));
		if (body.op === "browser") {
			respondJson(res, 200, await handleBrowserOp(browser, body));
			return;
		}
		if (typeof body.sessionId !== "string" || body.sessionId.length === 0 || body.sessionId.length > 200) {
			respondJson(res, 400, { error: "sessionId 缺失" });
			return;
		}
		if (body.op === "jobOutput" && typeof body.jobId === "string" && typeof body.callId === "string") {
			respondJson(res, 200, await readJobOutput(ctx, body.sessionId, body.jobId, body.callId));
			return;
		}
		if (body.op === "probe" && typeof body.url === "string") {
			respondJson(res, 200, await probeEmbeddable(body.url));
			return;
		}
		const root = await resolveSessionCwd(ctx, body.sessionId);
		if (root === void 0) {
			respondJson(res, 200, { root: false });
			return;
		}
		if (body.expectedRoot !== void 0 && body.expectedRoot !== root) throw new Error("会话工作目录已变化，请重新打开文件");
		if (body.op === "deliverables") {
			respondJson(res, 200, await listDeliverables(ctx, body.sessionId, root));
			return;
		}
		if (body.op === "list") {
			const level = await listLevel(resolveRelPath(root, body.rel ?? ""));
			respondJson(res, 200, {
				root: true,
				name: basename(root),
				rootPath: root,
				projectPath: await resolveSessionCwd(ctx, body.sessionId, true),
				...level
			});
			return;
		}
		if (body.op === "read") {
			respondJson(res, 200, {
				...await readEntry(resolveRelPath(root, body.rel)),
				rootPath: root
			});
			return;
		}
		if (body.op === "search" && typeof body.q === "string") {
			const query = body.q.trim();
			if (query.length < 1 || query.length > 100) throw new Error("搜索词长度须在 1–100 字符");
			if (body.mode === "content") {
				respondJson(res, 200, {
					mode: "content",
					...await searchContent(root, query)
				});
				return;
			}
			respondJson(res, 200, await searchNames(root, query));
			return;
		}
		if (body.op === "download") {
			const path = resolveRelPath(root, body.rel);
			if (path === root) throw new Error("不能下载工作区根");
			const info = await stat(path);
			if (info.isDirectory()) throw new Error("目标是目录");
			if (info.size > MAX_DOWNLOAD_BYTES) throw new Error("文件超过下载上限");
			res.writeHead(200, {
				"content-type": "application/octet-stream",
				"content-length": info.size,
				"content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`
			});
			const stream = createReadStream(path);
			stream.on("error", () => {
				res.destroy();
			});
			stream.pipe(res);
			return;
		}
		if (body.op === "upload" && typeof body.dataB64 === "string") {
			const path = resolveRelPath(root, body.rel);
			if (path === root) throw new Error("缺少文件名");
			const bytes = Buffer.from(body.dataB64, "base64");
			if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`文件超过 ${String(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上传上限`);
			if (body.overwrite !== true) {
				let exists = true;
				try {
					await lstat(path);
				} catch {
					exists = false;
				}
				if (exists) {
					respondJson(res, 409, {
						error: "目标已存在",
						exists: true
					});
					return;
				}
			}
			await mkdir(dirname(path), { recursive: true });
			respondJson(res, 200, {
				ok: true,
				...await writeBytes(path, bytes, 384)
			});
			return;
		}
		if (body.op === "write" && typeof body.content === "string") {
			const path = resolveRelPath(root, body.rel);
			if (path === root) throw new Error("不能写工作区根");
			respondJson(res, 200, {
				ok: true,
				...await writeEntry(path, body.content)
			});
			return;
		}
		if (body.op === "create") {
			const path = resolveRelPath(root, body.rel);
			if (path === root) throw new Error("缺少名称");
			if (body.dir === true) await mkdir(path, { recursive: true });
			else await writeFile(path, "", {
				flag: "wx",
				mode: 420
			});
			respondJson(res, 200, { ok: true });
			return;
		}
		if (body.op === "rename") {
			const from = resolveRelPath(root, body.rel);
			const to = resolveRelPath(root, body.to);
			if (from === root || to === root) throw new Error("不能重命名工作区根");
			let exists = true;
			try {
				await lstat(to);
			} catch {
				exists = false;
			}
			if (exists) throw new Error("目标名称已存在");
			await rename(from, to);
			respondJson(res, 200, { ok: true });
			return;
		}
		if (body.op === "remove") {
			const path = resolveRelPath(root, body.rel);
			if (path === root) throw new Error("不能删除工作区根");
			const info = await lstat(path);
			if (info.isDirectory() && body.recursive !== true) throw new Error("目录删除需要 recursive 确认");
			await rm(path, {
				recursive: info.isDirectory(),
				force: false
			});
			respondJson(res, 200, { ok: true });
			return;
		}
		respondJson(res, 400, { error: "unknown op" });
	} catch (err) {
		respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* The live view: one SSE stream per open panel, fed by the target's CDP
* screencast — Chrome pushes a frame per visual change (typing echo, scroll,
* animation) and nothing while idle, so interaction is as fast as the wire
* instead of a poll tick. `nav` events carry url/title/history bits; `gone`
* ends the stream when the tab closes. A 20s comment heartbeat keeps proxies
* from reaping the idle connection.
*/
async function handleBrowserStream(browser, targetId, req, res) {
	if (targetId.length === 0) {
		respondJson(res, 400, { error: "参数 id 缺失" });
		return;
	}
	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-store",
		connection: "keep-alive",
		"x-accel-buffering": "no"
	});
	res.write(": stream open\n\n");
	let closed = false;
	let choked = false;
	let chokedFrame;
	const push = (event) => {
		if (!res.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`)) choked = true;
		if (event.kind === "gone") {
			closed = true;
			chokedFrame = void 0;
			res.end();
		}
	};
	res.on("drain", () => {
		choked = false;
		if (closed || chokedFrame === void 0) return;
		const frame = chokedFrame;
		chokedFrame = void 0;
		push(frame);
	});
	const send = (event) => {
		if (closed) return;
		if (event.kind === "frame" && choked) {
			chokedFrame = event;
			return;
		}
		push(event);
	};
	let unsubscribe;
	try {
		unsubscribe = await browser.subscribe(targetId, send);
	} catch (err) {
		send({
			kind: "fail",
			error: err instanceof Error ? err.message : String(err)
		});
		send({ kind: "gone" });
		return;
	}
	const heartbeat = setInterval(() => {
		if (!closed) res.write(": hb\n\n");
	}, 2e4);
	req.on("close", () => {
		closed = true;
		clearInterval(heartbeat);
		unsubscribe?.();
	});
}
/**
* SSE stream of the global agent-activity channel: one `agent` event per
* model-driven browser action, so the panel can follow the tab the agent is
* operating and animate a cursor at the click point. Independent of the
* per-tab screencast stream (that one is keyed by targetId).
*/
function handleAgentStream(browser, req, res) {
	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-store",
		connection: "keep-alive",
		"x-accel-buffering": "no"
	});
	res.write(": agent stream open\n\n");
	let closed = false;
	const unsubscribe = browser.subscribeAgent((event) => {
		if (closed) return;
		res.write(`event: agent\ndata: ${JSON.stringify(event)}\n\n`);
	});
	const heartbeat = setInterval(() => {
		if (!closed) res.write(": hb\n\n");
	}, 2e4);
	req.on("close", () => {
		closed = true;
		clearInterval(heartbeat);
		unsubscribe();
	});
}
/**
* Dispatch one real-browser op. Numbers arrive as JSON numbers; anything
* missing or mistyped throws into the route's uniform 400.
*/
async function handleBrowserOp(browser, body) {
	const cmd = body.cmd;
	const id = typeof body.id === "string" ? body.id : "";
	const num = (key) => {
		const value = body[key];
		if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`参数 ${key} 缺失`);
		return value;
	};
	if (cmd === "detect") return { browsers: detectBrowsers() };
	if (cmd === "restart") {
		browser.restart();
		return { ok: true };
	}
	if (cmd === "viewport") {
		await browser.setViewport(num("width"), num("height"));
		return { ok: true };
	}
	if (cmd === "tabs") return { tabs: await browser.tabs() };
	if (cmd === "new") {
		const url = typeof body.url === "string" ? body.url : void 0;
		return { tab: await browser.newTab(url) };
	}
	if (id.length === 0) throw new Error("参数 id 缺失");
	if (cmd === "close") {
		await browser.closeTab(id);
		return { ok: true };
	}
	if (cmd === "nav" && typeof body.url === "string") {
		await browser.navigate(id, body.url);
		return { ok: true };
	}
	if (cmd === "back") {
		await browser.history(id, "back");
		return { ok: true };
	}
	if (cmd === "forward") {
		await browser.history(id, "forward");
		return { ok: true };
	}
	if (cmd === "reload") {
		await browser.reload(id);
		return { ok: true };
	}
	if (cmd === "frame") return await browser.frame(id);
	if (cmd === "click") {
		await browser.click(id, num("x"), num("y"), body.double === true);
		return { ok: true };
	}
	if (cmd === "down") {
		await browser.mouseDown(id, num("x"), num("y"), typeof body.clickCount === "number" ? body.clickCount : 1);
		return { ok: true };
	}
	if (cmd === "move") {
		await browser.mouseMove(id, num("x"), num("y"));
		return { ok: true };
	}
	if (cmd === "hover") return {
		ok: true,
		cursor: await browser.hoverAt(id, num("x"), num("y"))
	};
	if (cmd === "up") {
		await browser.mouseUp(id, num("x"), num("y"), typeof body.clickCount === "number" ? body.clickCount : 1);
		return { ok: true };
	}
	if (cmd === "scroll") {
		await browser.scroll(id, num("x"), num("y"), num("dx"), num("dy"));
		return { ok: true };
	}
	if (cmd === "type" && typeof body.text === "string") {
		await browser.typeText(id, body.text);
		return { ok: true };
	}
	if (cmd === "key" && typeof body.key === "string") {
		await browser.key(id, body.key);
		return { ok: true };
	}
	throw new Error("未知浏览器操作");
}
/**
* Register the workbench route. Mounted inside a `ctx.effect`, whose disposer
* this returns (it also kills the headless browser the route may have
* launched).
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (workbenchEnabled gate).
* @returns the route registration disposer.
*/
function installWorkbench(ctx, scope, browser) {
	const unregister = ctx.webServer.register({
		kind: "exact",
		path: WORKBENCH_ROUTE_PATH,
		handler: (req, res) => handleWorkbenchRoute(ctx, req, res, scope, browser)
	});
	const disposeTool = installAgentBrowserTool(ctx, scope, browser);
	return () => {
		disposeTool();
		unregister();
	};
}
//#endregion
//#region src/web-search-bing.ts
/**
* 必应网页搜索后端(`web-search-bing`)— 用工作台那台无头 Chrome 开 bing.com 搜索,
* 替代 DSH 默认的 DeepSeek 付费搜索。
*
* 通过浏览器搜索页面获取结果，不依赖付费 API。
* 浏览器 profile 位于 `$DSH_HOME/ypuddin-browser`，登录态长期保留。
* 本插件不验证或承诺 Microsoft Rewards 积分到账。
*
* 结果从 `#b_results > li.b_algo` 解析(标题/链接/摘要)。`web.searchProvider` 经
* cordis.patch.yml 的 `web` 行整键覆盖切换(补丁语义同 sub-tune),关掉功能就还原
* 先前的用户配置或宿主默认值。
*
* @module @ypuddin-neko/ypuddin-dsh-tools/web-search-bing
*/
/** Provider 注册 id;`web.searchProvider` 指到它即选中必应。 */
const BING_PROVIDER_ID = "bing";
/** 结果摘要截断(模型上下文保护)。 */
const SNIPPET_MAX = 600;
/** 连续两次搜索的最小间隔(真人节奏,别让必应弹"异常访问")。 */
const MIN_INTERVAL_MS = 1200;
/** 结果渲染等待:每 400ms 探一次,最多 ~10s。 */
const WAIT_POLL_MS = 400;
const WAIT_MAX_MS = 1e4;
/** web 行在 dsh-base 组合里的 id。 */
const WEB_ROW_ID = "web";
const PATCH_OWNER = "ypuddin-dsh-tools: bing provider override";
/** 是否为本功能写的覆盖行:同 id、无 name、无 insert 的纯 config 覆盖。 */
function isBingRow(row, comment) {
	if (typeof row !== "object" || row === null) return false;
	const r = row;
	if (r.id !== WEB_ROW_ID || "name" in r || "insert" in r) return false;
	if (comment?.includes(PATCH_OWNER)) return r.config?.searchProvider === BING_PROVIDER_ID;
	const config = r.config;
	return Object.keys(r).length === 2 && config !== void 0 && Object.keys(config).length === 2 && config.searchProvider === "bing" && config.fetchProvider === "http";
}
/** Maintain the owned search override while preserving native edits and the fetch provider. */
function reconcileBingPatch(doc, bing, base) {
	const seq = doc.contents;
	if (!isSeq(seq)) throw new Error("cordis.patch.yml 的根不是列表");
	let changed = false;
	for (const node of seq.items) {
		if (!isMap(node) || node.get("id") !== WEB_ROW_ID || !node.commentBefore?.includes(PATCH_OWNER)) continue;
		const config = node.get("config");
		if (isMap(config) && config.get("searchProvider") !== "bing") {
			node.commentBefore = node.commentBefore.replace(PATCH_OWNER, "").trim() || void 0;
			changed = true;
		}
	}
	const rows = doc.toJS();
	const owned = rows.map((row, i) => isBingRow(row, isMap(seq.items[i]) ? seq.items[i].commentBefore : void 0));
	const inherited = { ...base };
	rows.forEach((row, i) => {
		if (!owned[i] && row.id === WEB_ROW_ID && typeof row.config === "object") Object.assign(inherited, row.config);
	});
	const edited = {};
	rows.forEach((row, i) => {
		if (!owned[i] || row.config === null || typeof row.config !== "object") return;
		for (const [key, value] of Object.entries(row.config)) if (key !== "searchProvider" && !isDeepStrictEqual(value, inherited[key])) edited[key] = value;
	});
	if (Object.keys(edited).length > 0) {
		doc.add({
			id: WEB_ROW_ID,
			config: {
				...inherited,
				...edited
			}
		});
		changed = true;
	}
	return setOwnedConfigOverride(doc, WEB_ROW_ID, PATCH_OWNER, bing ? { searchProvider: "bing" } : void 0, isBingRow, base) || changed;
}
async function applySearchProviderPatch(ctx, bing, active, setReconciling) {
	const base = readSettingsNamespace(ctx, WEB_ROW_ID, "base") ?? { fetchProvider: "http" };
	try {
		if (!reconcileBingPatch(await readPatch(), bing, base)) return;
	} catch {}
	let wrote = false;
	await afterConfigChange(async () => {
		if (active?.() !== true) return;
		await withPatchLock(async () => {
			if (active?.() !== true) return;
			const doc = await readPatch();
			if (reconcileBingPatch(doc, bing, base)) {
				await writePatch(doc.toString());
				wrote = true;
			}
		});
	}, ctx);
	if (!wrote || active?.() !== true) return;
	const editor = ctx.get("configEditor");
	const entry = editor?.entries().find((row) => row.options.id === WEB_ROW_ID);
	if (editor !== void 0 && entry !== void 0) await afterConfigChange(async () => {
		if (!active()) return;
		setReconciling?.(true);
		try {
			await editor.edit(entry, (current) => current);
		} finally {
			setReconciling?.(false);
		}
	}, ctx);
}
/** 结果提取:在 bing.com 结果页里跑,返回 [{url,title,snippet}]。
*  用 textContent 而不是 innerText:必应风控会给 li.b_algo 上 visibility:hidden
*  (布局还在、innerText 返回空),textContent 不受可见性影响。2026-09 实测。 */
const EXTRACT_JS = `(() => {
  const out = []
  for (const li of document.querySelectorAll('#b_results > li.b_algo')) {
    const a = li.querySelector('h2 a')
    if (!a) continue
    const url = a.href || ''
    const title = (a.textContent || '').trim()
    if (!url || !title) continue
    const cap = li.querySelector('.b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, .b_paractl')
    out.push({ url, title, snippet: cap ? (cap.textContent || '').trim() : '' })
  }
  return JSON.stringify(out)
})()`;
/** 真人校验/同意页探测(出现时给一句明确的引导,不把"没结果"当"搜不到")。 */
const STATE_JS = `(() => JSON.stringify({
  ready: document.readyState,
  results: document.querySelectorAll('#b_results > li.b_algo').length,
  hasResults: !!document.querySelector('#b_results'),
  captcha: !!(document.querySelector('#b_captcha, .b_captcha, iframe[src*="captcha"], #captcha')),
  consent: !!(document.querySelector('#bnp_consent_link, .bnp_btn_accept, #consent')),
  url: location.href
}))()`;
/** 必应结果链接是 `https://www.bing.com/ck/a?...&u=a1<base64url>` 的跳转包装;
*  解开成真实 URL(base64url 段里还套着一层 percent-encoding)。解不开就保留原样。 */
function unwrapBingUrl(url) {
	try {
		const u = new URL(url);
		if (!u.hostname.endsWith(".bing.com") || !u.pathname.startsWith("/ck/")) return url;
		const wrapped = u.searchParams.get("u");
		if (wrapped === null || !wrapped.startsWith("a1")) return url;
		const b64 = wrapped.slice(2).replace(/-/g, "+").replace(/_/g, "/");
		const padded = b64 + "=".repeat((4 - b64.length % 4) % 4);
		const decoded = Buffer.from(padded, "base64").toString("utf8");
		return decoded.startsWith("http") ? decodeURIComponent(decoded) : url;
	} catch {
		return url;
	}
}
/**
* 必应搜索 provider:每次搜索开一个静默标签页,导航到 bing.com/search,等结果渲染,
* 提取后关页。间隔节奏和真人 UA + 非 webdriver 的指纹(浏览器基建本来就做)一起,
* 把"异常访问"概率压低。
*/
var BingSearchProvider = class {
	browser;
	id = BING_PROVIDER_ID;
	title = "Bing（无头浏览器）";
	description = {
		en: "Search bing.com through the workbench headless Chromium profile without a paid search API.",
		zh: "通过工作台无头 Chrome 打开 bing.com 搜索，不依赖付费搜索 API。"
	};
	lastSearchAt = 0;
	constructor(browser) {
		this.browser = browser;
	}
	available() {
		return true;
	}
	async search(request, signal) {
		if (signal?.aborted) throw new Error("必应搜索已取消");
		const gap = MIN_INTERVAL_MS - (Date.now() - this.lastSearchAt);
		if (gap > 0) await new Promise((r) => setTimeout(r, gap));
		this.lastSearchAt = Date.now();
		if (signal?.aborted) throw new Error("必应搜索已取消");
		const maxResults = request.maxResults ?? 10;
		const tab = await this.browser.newTab("about:blank");
		try {
			const url = `https://www.bing.com/search?q=${encodeURIComponent(request.query)}&count=${String(maxResults + 8)}&setlang=zh-Hans`;
			await this.browser.navigate(tab.id, url);
			let parsed = {};
			const deadline = Date.now() + WAIT_MAX_MS;
			while (Date.now() < deadline) {
				if (signal?.aborted) throw new Error("必应搜索已取消");
				const raw = await this.browser.evaluate(tab.id, STATE_JS).catch(() => void 0);
				if (typeof raw === "string") try {
					parsed = JSON.parse(raw);
				} catch {}
				if ((parsed.results ?? 0) > 0 || parsed.captcha === true) break;
				await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
			}
			if (parsed.captcha === true) throw new Error("必应弹出了真人验证(异常访问拦截)。请在「工作台 → 浏览器」里手动过一次验证,之后搜索会恢复。");
			const rawItems = await this.browser.evaluate(tab.id, EXTRACT_JS).catch(() => void 0);
			let items = typeof rawItems === "string" ? JSON.parse(rawItems).map((item) => ({
				url: unwrapBingUrl(item.url),
				title: item.title,
				...item.snippet.length > 0 ? { snippet: item.snippet.slice(0, SNIPPET_MAX) } : {}
			})) : [];
			if (items.length === 0) {
				await this.browser.reload(tab.id).catch(() => void 0);
				const retryDeadline = Date.now() + WAIT_MAX_MS;
				while (Date.now() < retryDeadline) {
					if (signal?.aborted) throw new Error("必应搜索已取消");
					const probe = await this.browser.evaluate(tab.id, STATE_JS).catch(() => void 0);
					if (((typeof probe === "string" ? JSON.parse(probe) : {}).results ?? 0) > 0) break;
					await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
				}
				const retryRaw = await this.browser.evaluate(tab.id, EXTRACT_JS).catch(() => void 0);
				items = typeof retryRaw === "string" ? JSON.parse(retryRaw).map((item) => ({
					url: unwrapBingUrl(item.url),
					title: item.title,
					...item.snippet.length > 0 ? { snippet: item.snippet.slice(0, SNIPPET_MAX) } : {}
				})) : [];
			}
			if (items.length === 0) {
				const raw = await this.browser.evaluate(tab.id, STATE_JS).catch(() => void 0);
				const state = typeof raw === "string" ? JSON.parse(raw) : void 0;
				if (state?.captcha === true) throw new Error("必应需要真人验证，请在「工作台 → 浏览器」打开 bing.com 完成验证后重试。");
				if (state?.hasResults !== true) throw new Error("必应未加载出搜索结果页面，请检查工作台浏览器的网络或验证提示后重试。");
			}
			return {
				sources: items.slice(0, maxResults),
				truncated: items.length > maxResults
			};
		} finally {
			await this.browser.closeTab(tab.id).catch(() => void 0);
		}
	}
};
/** 安装:开关开着就注册 provider + 把 `web.searchProvider` 指到必应;关掉就还原。 */
function installWebSearchBing(ctx, scope, browser) {
	let last;
	let disposed = false;
	let reconciling = false;
	let chain = Promise.resolve();
	const sync = () => {
		const on = scope.get().bingSearchEnabled === true;
		if (disposed || reconciling || ctx.get("web") === void 0) return;
		if (on === last) return;
		last = on;
		chain = chain.then(async () => {
			if (!disposed) await applySearchProviderPatch(ctx, on, () => !disposed, (v) => {
				reconciling = v;
			});
		}).catch((error) => {
			last = void 0;
			console.warn("[ypuddin-dsh-tools] 必应搜索补丁写入失败:", error);
		});
	};
	sync();
	const unwatch = scope.watch(() => {
		sync();
	});
	const provider = new BingSearchProvider(browser);
	const fiber = ctx.inject(["web"], (child) => {
		const web = child.get("web");
		if (web === void 0) {
			child.logger.warn("[web-search-bing] web 服务解析为空,必应搜索 provider 无法注册");
			return;
		}
		const unregister = web.registerSearchProvider(provider);
		if (!reconciling) {
			last = void 0;
			sync();
		}
		return unregister;
	});
	return async () => {
		disposed = true;
		unwatch();
		const base = readSettingsNamespace(ctx, WEB_ROW_ID, "base") ?? { fetchProvider: "http" };
		const capturedDir = profileDir();
		const capturedPatch = patchPath();
		let needsCleanup = false;
		try {
			needsCleanup = reconcileBingPatch(await readPatch(), false, base);
		} catch {
			needsCleanup = false;
		}
		if (needsCleanup) setTimeout(() => {
			withFileLock(join(capturedDir, "package.json"), async () => {
				const raw = await readFile(capturedPatch, "utf8").catch(() => "[]\n");
				const doc = parseDocument(raw.trim().length > 0 ? raw : "[]\n");
				if (doc.errors.length === 0 && isSeq(doc.contents) && reconcileBingPatch(doc, false, base)) await writeFileAtomic(capturedPatch, doc.toString(), { mode: 384 });
			}, { waitMs: 1e4 }).catch(() => void 0);
		}, 50).unref?.();
		await fiber.dispose();
	};
}
//#endregion
//#region src/archive-delete.ts
/**
* 原生功能优化 · 已归档会话可删除 (`optArchiveDelete`) — the host half of the
* one thing DSH's own Archived-sessions page (0.1.6, ui-settings-unarchive-
* sessions) cannot do: reclaim an archived session's disk space. DSH ships no
* session delete at all (session-controller has `archiveSession` only; the
* native page offers Unarchive). This route lists the archived set with
* on-disk sizes and deletes one session's artifacts; the client half
* (`client/archive-delete.ts`) grafts a 删除 button onto each native row.
*
* Carved out of the retired 会话归档 feature (0.91.0): the release path that
* probed registry internals is gone (native Unarchive covers it), only the
* deletion path survives, unchanged in its safety rules —
*
*  - `node:fs.rm` on the session's OWN directory, never a shell, and only after
*    three checks: the located artifact is named `session.jsonl*` /
*    `session.vN.jsonl*`, its directory basename equals the id's encoded
*    segment, and the directory is not the persistence root;
*  - a running session is refused; a live-in-memory one is detached first and
*    the final flush is awaited before the directory goes;
*  - after the rm the id is detached from every workspace's ownership account
*    and pruned from the archive set (detach first — pruning alone would un-hide
*    a session whose history is gone and leave a dead row in the workspace).
*
* @module @ypuddin-neko/ypuddin-dsh-tools/archive-delete
*/
/** Web route the client graft talks to. */
const ARCHIVE_DELETE_ROUTE_PATH = "/ypuddin/archived";
/** Directory-size walk depth cap (a session dir is flat; 6 is generous). */
const MAX_SIZE_DEPTH = 6;
/** Header out of a `list()` row, whichever shape the backend speaks. */
function headerOf(row) {
	return row.header !== void 0 && typeof row.header === "object" ? row.header : row;
}
/**
* Copy of the jsonl backend's `encodeSegment` — the on-disk spelling of one
* path segment. Deletion compares the located directory's basename against
* `encodeSessionSegment(sessionId)`, so only the session's own directory matches.
* @param raw - the raw segment (the session id).
* @returns the encoded on-disk segment.
*/
function encodeSessionSegment(raw) {
	if (raw === ".") return "~002E";
	if (raw === "..") return "~002E~002E";
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		const ch = String.fromCharCode(code);
		if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
		else out += "~" + code.toString(16).toUpperCase().padStart(4, "0");
	}
	return out;
}
/** Recursive byte size of a path; undefined when the root cannot be stat'ed. */
async function sizeOf(path, depth = 0) {
	let info;
	try {
		info = await stat(path);
	} catch {
		return;
	}
	if (!info.isDirectory()) return info.size;
	if (depth >= MAX_SIZE_DEPTH) return 0;
	let total = 0;
	let names = [];
	try {
		names = await readdir(path);
	} catch {
		return total;
	}
	for (const name of names) total += await sizeOf(join(path, name), depth + 1) ?? 0;
	return total;
}
/** The archived ids in registry order. */
function archivedIds(ctx) {
	return ctx.get("workspaceRegistry")?.archivedSessionIds ?? [];
}
/**
* Locate one session's artifact and its per-session directory, refusing
* anything off the jsonl layout (`root/<project>/<encoded-id>/session[.vN].jsonl[.zstd]`).
*/
function locateSessionDir(persistence, header, sessionId) {
	let location;
	try {
		location = persistence.locate?.(header);
	} catch {
		return;
	}
	const file = location?.path;
	if (typeof file !== "string" || file.length === 0) return void 0;
	if (!/^session(\.v\d+)?\.jsonl/.test(basename(file))) return void 0;
	const dir = dirname(file);
	if (basename(dir) !== encodeSessionSegment(sessionId)) return void 0;
	return {
		file,
		dir
	};
}
/** Remove ids from the durable archive set, inside the registry's own operation queue. */
async function removeFromArchive(ctx, sessionIds) {
	const registry = ctx.get("workspaceRegistry");
	if (registry?.archivedSessionIds === void 0) throw new Error("workspaceRegistry 不可用");
	const enqueue = registry.enqueueOperation;
	const setState = registry.setState;
	if (typeof enqueue !== "function" || typeof setState !== "function") throw new Error("DSH 版本不兼容:注册表内部接口已变动,无法改写归档集合(文件已删,重启 DSH 后该条会自行消失)");
	const drop = new Set(sessionIds);
	await enqueue.call(registry, async () => {
		const state = registry.state;
		if (state?.archivedSessionIds === void 0) throw new Error("workspace registry 未启动");
		if (!state.archivedSessionIds.some((id) => drop.has(id))) return;
		await setState.call(registry, {
			...state,
			archivedSessionIds: state.archivedSessionIds.filter((id) => !drop.has(id))
		});
	});
}
/**
* Remove one session from every workspace's durable ownership account
* (`Workspace.detachSession` — public and idempotent). Without this, deleting
* the artifacts leaves a ghost row: the registry still maps the id to its
* workspace, so the sidebar shows a session whose history no longer exists.
*/
async function detachFromWorkspaces(ctx, sessionId) {
	const registry = ctx.get("workspaceRegistry");
	if (typeof registry?.list !== "function") throw new Error("workspaceRegistry.list 不可用,无法把会话从工作区中摘除;请重启 DSH 让工作区自愈");
	const failures = [];
	for (const workspace of registry.list()) {
		if (typeof workspace.detachSession !== "function") continue;
		try {
			await workspace.detachSession(sessionId);
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length > 0) throw new Error(`从工作区摘除会话失败: ${failures.map(String).join("; ")}`);
}
/** Whether the session's agent is mid-turn. */
function isRunning(ctx, sessionId) {
	try {
		return ctx.get("agents")?.get(sessionId)?.status === "running";
	} catch {
		return false;
	}
}
/** Archived set with sizes. Read-only: an entry whose artifact is gone is reported as `missing`, never touched. */
async function handleList(ctx) {
	const ids = [...archivedIds(ctx)];
	if (ids.length === 0) return {
		items: [],
		totalBytes: 0
	};
	const persistence = ctx.get("sessionPersistence");
	const headers = /* @__PURE__ */ new Map();
	if (persistence !== void 0) try {
		for (const row of await persistence.list()) {
			const header = headerOf(row);
			if (typeof header.id === "string") headers.set(header.id, header);
		}
	} catch {}
	const sessions = ctx.get("sessions");
	const items = [];
	let totalBytes = 0;
	for (const id of ids) {
		const header = headers.get(id);
		let sizeBytes = null;
		if (header !== void 0 && persistence !== void 0) {
			const located = locateSessionDir(persistence, header, id);
			if (located !== void 0) sizeBytes = await sizeOf(located.dir) ?? null;
		}
		if (sizeBytes !== null) totalBytes += sizeBytes;
		let live = false;
		try {
			live = sessions?.get(id) !== void 0;
		} catch {}
		items.push({
			id,
			sizeBytes,
			missing: header === void 0,
			live,
			running: isRunning(ctx, id)
		});
	}
	return {
		items,
		totalBytes
	};
}
/** Delete one archived session's artifacts from disk and drop it from workspaces + archive set. */
async function handleDelete(ctx, sessionId) {
	if (!archivedIds(ctx).includes(sessionId)) throw new Error(`会话 ${sessionId} 不在归档集合中`);
	if (isRunning(ctx, sessionId)) throw new Error("会话正在运行中,无法删除");
	const sessions = ctx.get("sessions");
	let live = false;
	try {
		live = sessions?.get(sessionId) !== void 0;
	} catch {}
	const persistence = ctx.get("sessionPersistence");
	if (persistence === void 0 || typeof persistence.flush !== "function" || typeof persistence.open !== "function") throw new Error("持久化服务缺少安全删除屏障，已保持原样");
	if (live) {
		const entry = sessions?.store?.get(sessionId);
		if (typeof entry?.detach !== "function") throw new Error("会话仍驻留内存且无法移除;请重启 DSH 后重试删除");
		entry.detach();
	}
	await persistence.flush();
	let ownership;
	for (let attempt = 0;; attempt++) try {
		ownership = await persistence.open(sessionId, "write");
		break;
	} catch (error) {
		if (error instanceof Error && error.name === "SessionPersistenceNotFoundError") break;
		if (!(error instanceof Error) || error.name !== "SessionAlreadyOwnedError" || attempt >= 40) throw error;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	try {
		if (isRunning(ctx, sessionId) || sessions?.get(sessionId) !== void 0) throw new Error("会话重新被打开，已取消删除");
		const header = (await persistence.list()).map(headerOf).find((row) => row.id === sessionId);
		if (header !== void 0 && ownership === void 0) throw new Error("会话持久化状态发生变化，已取消删除");
		let sizeBytes = 0;
		let deleted = false;
		if (header !== void 0) {
			const located = locateSessionDir(persistence, header, sessionId);
			if (located === void 0) throw new Error("无法安全定位会话目录(持久化后端不支持或布局不符),已保持原样");
			sizeBytes = await sizeOf(located.dir) ?? 0;
			await rm(located.dir, {
				recursive: true,
				force: true
			});
			deleted = true;
		}
		await detachFromWorkspaces(ctx, sessionId);
		await removeFromArchive(ctx, [sessionId]);
		return {
			ok: true,
			deleted,
			sizeBytes
		};
	} finally {
		await ownership?.close();
	}
}
async function handleRoute(ctx, req, res, scope) {
	const settings = scope.get();
	if (settings.uiOptimize !== true || settings.optArchiveDelete !== true) {
		respondJson(res, 404, { error: "archive delete disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	if (req.method !== "PUT") {
		res.writeHead(405, { allow: "PUT" });
		res.end();
		return;
	}
	try {
		const body = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES));
		if (body.op === "list") {
			respondJson(res, 200, await handleList(ctx));
			return;
		}
		if (body.op === "delete") {
			const sessionId = body.sessionId;
			if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 200) {
				respondJson(res, 400, { error: "sessionId 缺失" });
				return;
			}
			respondJson(res, 200, await handleDelete(ctx, sessionId));
			return;
		}
		respondJson(res, 400, { error: "unknown op" });
	} catch (err) {
		respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}
/**
* Register the archive-delete route (gated by `uiOptimize` + `optArchiveDelete`).
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope.
* @returns the route registration disposer.
*/
function installArchiveDelete(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: ARCHIVE_DELETE_ROUTE_PATH,
		handler: (req, res) => {
			handleRoute(ctx, req, res, scope);
		}
	});
}
//#endregion
//#region src/terminal.ts
/**
* 文件工作台 · 终端 — a real interactive shell in the panel, without node-pty:
* the host spawns the user's shell under the system python3's pty bridge,
* which allocates a genuine pty (colors, raw mode, interactive programs) and —
* unlike macOS `script(1)`, which dies with "tcgetattr: Operation not
* supported on socket" on Node's socketpair stdio — tolerates a non-tty
* parent. The initial size rides `stty cols/rows` before exec; later sizes
* arrive live over the bridge's fd-3 control pipe (TIOCSWINSZ + SIGWINCH) —
* zero native dependencies either way.
*
* Transport: PUT ops (`create` / `input` / `resize` / `rename` / `kill`) plus one
* GET SSE stream per viewer carrying base64 chunks (terminal bytes are
* binary-ish; SSE frames are text). A ring buffer replays the recent screen to
* late/reconnecting viewers. Shells outlive their viewers: GET `?op=list`
* enumerates the live ones (id / title / shell / session) so a reloaded page
* re-attaches instead of orphaning them; GET `?op=shells` lists the host's
* installed shells (`/etc/shells` ∩ executable, `$SHELL` first) so the tab strip
* can offer a picker — `create` only accepts a shell from that list.
* GET `?op=font` additionally serves the host's
* installed Nerd Font (candidate list below) so remote browsers without one
* render prompt glyphs (powerlevel10k etc.) instead of tofu. The route sits
* behind the workbench toggle and the toolbox trust tiers, and every terminal
* starts in the SESSION's workspace directory (resolved host-side from the
* sessionId, same contract as every workbench op).
*
* macOS and Linux only (`script` syntax differs per platform; Windows has
* neither) — the create op reports a readable error elsewhere.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/terminal
*/
/** Web route the terminal tab talks to. */
const TERMINAL_ROUTE_PATH = "/ypuddin/terminal";
/** Concurrent terminals across all sessions (each is a live shell process). */
const MAX_TERMINALS = 6;
/** Replay ring capacity per terminal (roughly a few screens of scrollback). */
const MAX_RING_BYTES = 262144;
/** Largest single input write (a paste). */
const MAX_INPUT_BYTES = 16384;
/** SSE heartbeat, keeps idle proxies from reaping the stream. */
const HEARTBEAT_MS = 15e3;
/**
* Fixed candidate paths of a host-installed Nerd Font, first match served by
* GET `?op=font` (no browser input reaches the filesystem). MesloLGS NF is
* powerlevel10k's recommended font, so a p10k host almost certainly has it.
*/
const FONT_CANDIDATES = () => [
	join(homedir(), "Library", "Fonts", "MesloLGS NF Regular.ttf"),
	"/Library/Fonts/MesloLGS NF Regular.ttf",
	join(homedir(), ".local", "share", "fonts", "MesloLGS NF Regular.ttf"),
	"/usr/local/share/fonts/MesloLGS NF Regular.ttf",
	"/usr/share/fonts/truetype/meslo/MesloLGS NF Regular.ttf"
];
const MAC_TERMINAL_FONT = `
ObjC.import('AppKit')
function run() {
  const prefs = $.NSUserDefaults.standardUserDefaults.persistentDomainForName('com.apple.Terminal')
  const profile = prefs.objectForKey('Default Window Settings')
  if (!profile.js) return ''
  const data = prefs.objectForKey('Window Settings').objectForKey(profile).objectForKey('Font')
  if (!data.js) return ''
  const font = $.NSKeyedUnarchiver.unarchivedObjectOfClassFromDataError($.NSFont, data, null)
  return font.familyName.js || ''
}`;
function terminalFontFamily() {
	if (process.platform !== "darwin") return Promise.resolve("");
	return new Promise((resolve) => {
		execFile("/usr/bin/osascript", [
			"-l",
			"JavaScript",
			"-e",
			MAC_TERMINAL_FONT
		], { timeout: 2e3 }, (error, stdout) => {
			if (error) console.warn("[ypuddin-dsh-tools] Cannot read Terminal.app font:", error.message);
			resolve(error ? "" : stdout.trim());
		});
	});
}
/** Serve the host's Nerd Font file, or 404 when none of the candidates exist. */
async function serveFont(res) {
	for (const path of FONT_CANDIDATES()) {
		let bytes;
		try {
			bytes = await readFile(path);
		} catch {
			continue;
		}
		res.writeHead(200, {
			"content-type": "font/ttf",
			"content-length": String(bytes.length),
			"cache-control": "public, max-age=604800"
		});
		res.end(bytes);
		return;
	}
	respondJson(res, 404, { error: "宿主机未安装可直供的 Nerd Font" });
}
/** Longest accepted tab title (after trimming; control chars stripped). */
const MAX_TITLE_CHARS = 60;
/**
* Installed shells the picker may offer and `create` may run: `/etc/shells`
* entries that exist and are executable, with the host's own `$SHELL` first.
* Browser input never becomes a path on its own — it must match one of these.
* Cached after the first read (the file changes about never).
*/
let shellsCache;
async function installedShells() {
	shellsCache ??= (async () => {
		const own = process.env.SHELL !== void 0 && process.env.SHELL.length > 0 ? process.env.SHELL : "/bin/zsh";
		let listed = [];
		try {
			listed = (await readFile("/etc/shells", "utf8")).split("\n").map((line) => line.trim()).filter((line) => line.startsWith("/"));
		} catch {}
		const candidates = [own, ...listed.filter((path) => path !== own)];
		const usable = [];
		for (const path of candidates) {
			if (/[\s'"\\$`]/.test(path)) continue;
			try {
				await access(path, constants.X_OK);
				usable.push(path);
			} catch {}
		}
		return usable.length > 0 ? usable : [own];
	})();
	return shellsCache;
}
/** Clamp one dimension to sane pty bounds. */
function dim(value, fallback, max) {
	return Math.max(5, Math.min(max, typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback));
}
/**
* The pty bridge run under the system python3: fork a real pty, exec
* `sh -c <argv[1]>` inside it, and copy bytes between our pipes and the pty
* master. Unlike `pty.spawn` it also reads a CONTROL pipe on fd 3 —
* `R <cols> <rows>\n` lines apply TIOCSWINSZ to the master and deliver
* SIGWINCH, which is what makes live resize work without node-pty.
* (macOS `script(1)` cannot be used at all: it dies on Node's socketpair
* stdio with "tcgetattr: Operation not supported on socket".)
*/
const PTY_BRIDGE = [
	"import os, pty, select, struct, fcntl, termios, signal, sys",
	"pid, fd = pty.fork()",
	"if pid == 0:",
	"    os.execvp(\"sh\", [\"sh\", \"-c\", sys.argv[1]])",
	"buf = b\"\"",
	"rs = [0, fd, 3]",
	"while True:",
	"    try:",
	"        r, _, _ = select.select(rs, [], [])",
	"    except OSError:",
	"        break",
	"    if 3 in r:",
	"        try:",
	"            d = os.read(3, 256)",
	"        except OSError:",
	"            d = b\"\"",
	"        if not d:",
	"            rs = [x for x in rs if x != 3]",
	"        else:",
	"            buf += d",
	"            while b\"\\n\" in buf:",
	"                line, buf = buf.split(b\"\\n\", 1)",
	"                p = line.split()",
	"                if len(p) == 3 and p[0] == b\"R\":",
	"                    try:",
	"                        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack(\"HHHH\", int(p[2]), int(p[1]), 0, 0))",
	"                        os.kill(pid, signal.SIGWINCH)",
	"                    except (OSError, ValueError):",
	"                        pass",
	"    if 0 in r:",
	"        try:",
	"            d = os.read(0, 65536)",
	"        except OSError:",
	"            d = b\"\"",
	"        if not d:",
	"            rs = [x for x in rs if x != 0]",
	"        else:",
	"            os.write(fd, d)",
	"    if fd in r:",
	"        try:",
	"            d = os.read(fd, 65536)",
	"        except OSError:",
	"            break",
	"        if not d:",
	"            break",
	"        os.write(1, d)",
	"os.waitpid(pid, 0)"
].join("\n");
/**
* Spawn the user's shell inside a fresh pty via the python bridge. The initial
* size rides an inner `sh -c 'stty …; exec shell -il'` (applies to the pty
* itself); later sizes arrive over the fd-3 control pipe. The inner command
* travels as an argv element (never through a shell string).
*/
function spawnShell(cwd, cols, rows, shell) {
	const inner = `stty cols ${String(cols)} rows ${String(rows)} 2>/dev/null; exec ${shell} -il`;
	return spawn("python3", [
		"-c",
		PTY_BRIDGE,
		inner
	], {
		cwd,
		stdio: [
			"pipe",
			"pipe",
			"pipe",
			"pipe"
		],
		env: {
			...process.env,
			TERM: "xterm-256color",
			LANG: process.env.LANG ?? "en_US.UTF-8"
		}
	});
}
/** Send one SSE frame. */
function sse(res, event, data) {
	res.write(`event: ${event}\ndata: ${data}\n\n`);
}
/**
* Register the terminal route and its process manager. The disposer kills
* every shell and closes every stream.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (workbenchEnabled gate — the
* terminal is part of the workbench, not a separate feature).
* @returns the route registration + manager disposer.
*/
function installTerminal(ctx, scope) {
	const terminals = /* @__PURE__ */ new Map();
	let fontLookup;
	const push = (record, chunk) => {
		record.ring.push(chunk);
		record.ringBytes += chunk.length;
		while (record.ringBytes > MAX_RING_BYTES && record.ring.length > 1) {
			const dropped = record.ring.shift();
			record.ringBytes -= dropped.length;
		}
		const b64 = chunk.toString("base64");
		for (const viewer of record.viewers) sse(viewer, "data", b64);
	};
	const closeViewers = (record) => {
		for (const viewer of record.viewers) try {
			viewer.end();
		} catch {}
		record.viewers.clear();
	};
	const killOne = (id) => {
		const record = terminals.get(id);
		if (record === void 0) return;
		record.alive = false;
		try {
			record.proc.kill("SIGHUP");
		} catch {}
		setTimeout(() => {
			try {
				record.proc.kill("SIGKILL");
			} catch {}
		}, 1500);
		closeViewers(record);
		terminals.delete(id);
	};
	/** Tab title from browser text: trimmed, control chars stripped, bounded; undefined when empty. */
	const cleanTitle = (value) => {
		if (typeof value !== "string") return void 0;
		const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_TITLE_CHARS);
		return cleaned.length > 0 ? cleaned : void 0;
	};
	const create = async (sessionId, cols, rows, shellWanted, titleWanted) => {
		if (process.platform === "win32") throw new Error("终端功能不支持 Windows 宿主");
		if (terminals.size >= MAX_TERMINALS) throw new Error(`终端数已达上限(${String(MAX_TERMINALS)}),先关闭一些`);
		const cwd = await resolveSessionCwd(ctx, sessionId);
		if (cwd === void 0) throw new Error("会话没有工作区目录");
		const shells = await installedShells();
		const shell = shellWanted === void 0 ? shells[0] ?? "/bin/zsh" : shells.find((path) => path === shellWanted);
		if (shell === void 0) throw new Error("不在宿主已安装 shell 列表里");
		const id = randomUUID();
		const proc = spawnShell(cwd, cols, rows, shell);
		const title = cleanTitle(titleWanted) ?? `${basename(shell)} ${String([...terminals.values()].filter((t) => t.shell === shell).length + 1)}`;
		const record = {
			proc,
			sessionId,
			title,
			shell,
			createdAt: Date.now(),
			ring: [],
			ringBytes: 0,
			viewers: /* @__PURE__ */ new Set(),
			alive: true
		};
		terminals.set(id, record);
		proc.stdout.on("data", (chunk) => {
			push(record, chunk);
		});
		proc.stderr.on("data", (chunk) => {
			push(record, chunk);
		});
		proc.on("error", (err) => {
			push(record, Buffer.from(`\r\n[终端启动失败] ${String(err)}\r\n`));
			record.alive = false;
		});
		proc.on("close", (code) => {
			record.alive = false;
			record.exitCode = code ?? -1;
			for (const viewer of record.viewers) sse(viewer, "exit", String(record.exitCode));
			closeViewers(record);
			terminals.delete(id);
		});
		return {
			id,
			title,
			shell
		};
	};
	const handler = async (req, res) => {
		if (scope.get().workbenchEnabled !== true) {
			respondJson(res, 404, { error: "workbench disabled" });
			return;
		}
		if (denied(req)) {
			respondJson(res, 403, { error: "forbidden" });
			return;
		}
		if (req.method === "GET") {
			const url = new URL(req.url ?? "/", "http://localhost");
			if (url.searchParams.get("op") === "font-info") {
				res.setHeader("cache-control", "private, no-store");
				fontLookup ??= terminalFontFamily().finally(() => {
					fontLookup = void 0;
				});
				respondJson(res, 200, {
					family: await fontLookup,
					meslo: FONT_CANDIDATES().some(existsSync)
				});
				return;
			}
			if (url.searchParams.get("op") === "font") {
				await serveFont(res);
				return;
			}
			if (url.searchParams.get("op") === "shells") {
				respondJson(res, 200, { shells: (await installedShells()).map((path, index) => ({
					path,
					name: basename(path),
					default: index === 0
				})) });
				return;
			}
			if (url.searchParams.get("op") === "list") {
				respondJson(res, 200, { terminals: [...terminals.entries()].filter(([, record]) => record.alive).sort((a, b) => a[1].createdAt - b[1].createdAt).map(([id, record]) => ({
					id,
					title: record.title,
					shell: record.shell,
					sessionId: record.sessionId,
					createdAt: record.createdAt
				})) });
				return;
			}
			const id = url.searchParams.get("id") ?? "";
			const record = terminals.get(id);
			if (record === void 0) {
				respondJson(res, 404, { error: "终端不存在(可能已退出)" });
				return;
			}
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-store",
				connection: "keep-alive",
				"x-accel-buffering": "no"
			});
			if (record.ring.length > 0) sse(res, "data", Buffer.concat(record.ring).toString("base64"));
			record.viewers.add(res);
			const beat = setInterval(() => {
				res.write(": hb\n\n");
			}, HEARTBEAT_MS);
			req.on("close", () => {
				clearInterval(beat);
				record.viewers.delete(res);
			});
			return;
		}
		if (req.method !== "PUT") {
			res.writeHead(405, { allow: "GET, PUT" });
			res.end();
			return;
		}
		try {
			const body = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES));
			if (body.op === "create") {
				if (typeof body.sessionId !== "string" || body.sessionId.length === 0 || body.sessionId.length > 200) {
					respondJson(res, 400, { error: "sessionId 缺失" });
					return;
				}
				respondJson(res, 200, await create(body.sessionId, dim(body.cols, 100, 500), dim(body.rows, 30, 200), typeof body.shell === "string" ? body.shell : void 0, body.title));
				return;
			}
			const id = typeof body.id === "string" ? body.id : "";
			const record = terminals.get(id);
			if (body.op === "input") {
				if (record === void 0 || !record.alive) {
					respondJson(res, 404, { error: "终端不存在或已退出" });
					return;
				}
				if (typeof body.data !== "string" || Buffer.byteLength(body.data) > MAX_INPUT_BYTES) {
					respondJson(res, 400, { error: "输入为空或过大" });
					return;
				}
				record.proc.stdin.write(body.data);
				respondJson(res, 200, { ok: true });
				return;
			}
			if (body.op === "resize") {
				if (record === void 0 || !record.alive) {
					respondJson(res, 404, { error: "终端不存在或已退出" });
					return;
				}
				const cols = dim(body.cols, 100, 500);
				const rows = dim(body.rows, 30, 200);
				const control = record.proc.stdio[3];
				if (control === void 0) {
					respondJson(res, 400, { error: "该终端不支持改尺寸" });
					return;
				}
				control.write(`R ${String(cols)} ${String(rows)}\n`);
				respondJson(res, 200, { ok: true });
				return;
			}
			if (body.op === "rename") {
				if (record === void 0) {
					respondJson(res, 404, { error: "终端不存在或已退出" });
					return;
				}
				const title = cleanTitle(body.title);
				if (title === void 0) {
					respondJson(res, 400, { error: "名字不能为空" });
					return;
				}
				record.title = title;
				respondJson(res, 200, {
					ok: true,
					title
				});
				return;
			}
			if (body.op === "kill") {
				killOne(id);
				respondJson(res, 200, { ok: true });
				return;
			}
			respondJson(res, 400, { error: "unknown op" });
		} catch (err) {
			respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
		}
	};
	const unregister = ctx.webServer.register({
		kind: "exact",
		path: TERMINAL_ROUTE_PATH,
		handler: (req, res) => {
			handler(req, res);
		}
	});
	return () => {
		unregister();
		for (const id of [...terminals.keys()]) killOne(id);
	};
}
//#endregion
//#region src/pet-assets.ts
/**
* 宠物素材路由 — serves the pet's art from the profile's `pet-assets/`
* directory, VPet-style: one folder per state, frames inside (optionally split
* into `start`/`loop`/`end` phase subfolders):
*
*   pet-assets/idle/loop/00.png…      ← sequence frames (preferred)
*   pet-assets/touch/start|loop|end/…
*   pet-assets/rig2.json, idle2-*.png ← legacy layered rigs (fallback)
*
* `?manifest=1` scans the directory into `{ fps, states }` so the widget knows
* what exists; `?name=<rel>` serves one file. Swapping art is "drop files in
* the folder + hard reload", never a plugin rebuild. Names are whitelisted per
* segment (no `..`, ≤3 segments) and resolve only inside the directory.
* Answers 404 while the pet is disabled; same trust-tier gate as every other
* toolbox route.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/pet-assets
*/
/** Web route the pet widget fetches art through. */
const PET_ASSET_ROUTE_PATH = "/ypuddin/pet-asset";
/** One path segment: filename-safe, no traversal. */
const SEG_RE$1 = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
const TYPES$1 = {
	".png": "image/png",
	".apng": "image/apng",
	".gif": "image/gif",
	".webp": "image/webp",
	".json": "application/json"
};
/** Frame extensions listed by the manifest scan. */
const FRAME_EXT = /* @__PURE__ */ new Set([
	".png",
	".apng",
	".gif",
	".webp"
]);
/** Asset roots in priority order: user profile override first, then bundled plugin assets. */
function assetRoots() {
	return [join(profileDir(), "pet-assets"), join(PLUGIN_ROOT, "pet-assets")];
}
/** Whether a relative asset path is safe: 1–3 whitelisted segments, no `..`. */
function validRel(rel) {
	if (rel.length === 0 || rel.length > 260 || rel.includes("..")) return false;
	const segs = rel.split("/");
	return segs.length <= 3 && segs.every((s) => SEG_RE$1.test(s));
}
/** Natural sort (frame `2` before `10`). */
function naturalSort(names) {
	return names.sort((a, b) => a.localeCompare(b, void 0, { numeric: true }));
}
/** Frame files directly inside a directory, naturally sorted (missing dir = empty). */
async function frameFiles(dir) {
	try {
		return naturalSort((await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && FRAME_EXT.has(extname(e.name).toLowerCase()) && SEG_RE$1.test(e.name)).map((e) => e.name));
	} catch {
		return [];
	}
}
/**
* Scan the asset root into the manifest: every state folder's frames, phase
* subfolders honored, bare files in the state folder counted as `loop`.
* `anim.json` at the root may carry `{ "fps": N }`.
*/
async function scanManifest(root) {
	let fps = 8;
	try {
		const conf = JSON.parse(await readFile(join(root, "anim.json"), "utf8"));
		if (typeof conf.fps === "number" && conf.fps >= 2 && conf.fps <= 30) fps = conf.fps;
	} catch {}
	const states = {};
	let dirs = [];
	try {
		dirs = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && SEG_RE$1.test(e.name)).map((e) => e.name);
	} catch {}
	for (const state of dirs) {
		const phases = {
			start: [],
			loop: [],
			end: []
		};
		for (const phase of [
			"start",
			"loop",
			"end"
		]) phases[phase] = (await frameFiles(join(root, state, phase))).map((f) => `${state}/${phase}/${f}`);
		if (phases.loop.length === 0) phases.loop = (await frameFiles(join(root, state))).map((f) => `${state}/${f}`);
		if (phases.start.length + phases.loop.length + phases.end.length > 0) states[state] = phases;
	}
	return {
		fps,
		states
	};
}
async function buildManifest() {
	for (const root of assetRoots()) {
		const manifest = await scanManifest(root);
		if (Object.keys(manifest.states).length > 0) return manifest;
	}
	return {
		fps: 8,
		states: {}
	};
}
/** Serve the manifest or one asset from `<profile>/pet-assets/` or bundled `pet-assets/` (404 on anything else). */
async function handlePetAsset(req, res, scope) {
	if (scope.get().petEnabled !== true) {
		respondJson(res, 404, { error: "pet disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	const url = new URL(req.url ?? "/", "http://local");
	if (url.searchParams.get("manifest") === "1") {
		respondJson(res, 200, await buildManifest());
		return;
	}
	const name = url.searchParams.get("name") ?? "";
	const type = TYPES$1[extname(name).toLowerCase()];
	if (!validRel(name) || type === void 0) {
		respondJson(res, 400, { error: "bad asset name" });
		return;
	}
	const relParts = name.split("/");
	let data;
	for (const root of assetRoots()) try {
		data = await readFile(join(root, ...relParts));
		break;
	} catch {}
	if (data === void 0) {
		respondJson(res, 404, { error: "not found" });
		return;
	}
	res.writeHead(200, {
		"content-type": type,
		"cache-control": "no-cache"
	});
	res.end(data);
}
/**
* Register the pet-asset route. Mounted inside an `ctx.effect`, whose disposer
* this returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (petEnabled gate).
* @returns the route registration disposer.
*/
function installPetAssets(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: PET_ASSET_ROUTE_PATH,
		handler: (req, res) => handlePetAsset(req, res, scope)
	});
}
//#endregion
//#region src/theme-assets.ts
/**
* 主题素材路由 — serves the Stardew theme's art and font from the profile's
* `theme-assets/` directory. A `prefix` route (`/ypuddin/theme-asset/<rel>`)
* rather than pet-assets' query-param shape, because the font package's css
* references its woff2 chunks with relative `url(./files/…)` — path-based
* URLs let the browser resolve those without any rewriting.
*
* Assets live under one subdirectory per theme id (`theme-assets/stardew/…`)
* and profile overrides take priority over the package. The final retry
* can explicitly request bundled files when an override is unreadable.
* Answers 404 while the theme feature is off; same
* trust-tier gate as every other toolbox route.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/theme-assets
*/
/** Web route prefix the theme stylesheet loads assets through. */
const THEME_ASSET_ROUTE_PATH = "/ypuddin/theme-asset";
/** One path segment: filename-safe, no traversal. */
const SEG_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
const TYPES = {
	".png": "image/png",
	".css": "text/css; charset=utf-8",
	".woff2": "font/woff2",
	".woff": "font/woff"
};
/** Whether a relative asset path is safe: 1–4 whitelisted segments, no `..`. */
function validThemeRel(rel) {
	if (rel.length === 0 || rel.length > 260 || rel.includes("..")) return false;
	const segs = rel.split("/");
	return segs.length <= 4 && segs.every((s) => SEG_RE.test(s));
}
/** Serve one file from `<profile>/theme-assets/` (404 on anything else). */
async function handleThemeAsset(req, res, scope) {
	if (scope.get().themeEnabled !== true) {
		respondJson(res, 404, { error: "theme disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	const url = new URL(req.url ?? "/", "http://local");
	const rel = decodeURIComponent(url.pathname.slice(20)).replace(/^\/+/, "");
	const type = TYPES[extname(rel).toLowerCase()];
	if (!validThemeRel(rel) || type === void 0) {
		respondJson(res, 400, { error: "bad asset name" });
		return;
	}
	const relParts = rel.split("/");
	const candidates = [join(PLUGIN_ROOT, "theme-assets", ...relParts)];
	if (!url.searchParams.has("bundled")) candidates.unshift(join(profileDir(), "theme-assets", ...relParts));
	let data;
	for (const file of candidates) try {
		data = await readFile(file);
		break;
	} catch {}
	if (data === void 0) {
		respondJson(res, 404, { error: "not found" });
		return;
	}
	if (rel === "stardew/font/index.css" && (url.searchParams.has("retry") || url.searchParams.has("bundled"))) {
		const suffix = url.searchParams.has("bundled") ? "?bundled=1" : "?retry=1";
		data = Buffer.from(data.toString().replace(/\.woff2?(?=['")])/g, (match) => match + suffix));
	}
	res.writeHead(200, {
		"content-type": type,
		"cache-control": "max-age=3600"
	});
	res.end(data);
}
/**
* Register the theme-asset route. Mounted inside an `ctx.effect`, whose
* disposer this returns.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (themeStardew gate).
* @returns the route registration disposer.
*/
function installThemeAssets(ctx, scope) {
	return ctx.webServer.register({
		kind: "prefix",
		path: THEME_ASSET_ROUTE_PATH,
		handler: (req, res) => handleThemeAsset(req, res, scope)
	});
}
//#endregion
//#region src/fetch-timeout.ts
/**
* Node 自带 fetch(undici)的响应头 / 正文超时覆盖——「模型超时」设置的第三层。
*
* 为什么需要它:模型请求从上到下有三道超时,任何一道先到都会以 TIMEOUT 结束请求并触发
* DSH 重试:
*   1. DSH 适配器的流空闲看门狗 `streamIdleTimeoutMs`(默认 300s,报错 "pi-ai stream idle
*      timeout after Nms");
*   2. OpenAI SDK 的请求超时(pi-ai `timeoutMs` → openai-node `timeout`,默认 600s,只盖
*      "发出请求到收到响应头"这一段);
*   3. undici 的 `headersTimeout` / `bodyTimeout`(默认各 300s):服务端 300s 不回响应头就
*      抛 HeadersTimeoutError,openai-node 按文案正则 /timed? ?out/ 把它归成
*      APIConnectionTimeoutError —— 会话日志里那句 "Request timed out." 就是它。
* 本地大模型服务(llm-deck 这类 MLX / llama 后端)通常把整段 prompt 预填完才 flush 响应头,
* 32k 上下文的 27B 预填轻松超过 300s;于是不管前两层放多宽,第三层都在 300s 掐断,重试
* 再预填再被掐,五次下来 GPU 白烧 25 分钟。0.52.0 的覆盖只调了第一层,这里补齐第三层
* (第二层走 settings,见 native-optimize.ts)。
*
* 怎么做:Node 22/24/26 内置 fetch 及第三方 undici 分别使用
* `Symbol.for('undici.globalDispatcher.2')` 与 `Symbol.for('undici.globalDispatcher.1')`
* 两个全局槽位(都是 writable):
*   - undici v8(Node 26 / dsh-http-proxy)把 v2 Agent 放 `.2`,把 `Dispatcher1Wrapper` 放 `.1`;
*   - undici v7.29.1(Electron 44 / Node 24.21)把同一个 v1 Agent 同时放到 `.2` 和 `.1`;
*   - 更老的 undici v6/v7 只写 `.1`。
* **绝不整个替换或猜测 `.1` 的构造函数**(对 v7 的 Agent 执行 `new legacy.constructor(wrapped)`
* 会把 `wrapped.connect` 误当成自定义 socket connector,导致后续所有 `fetch` 立刻抛
* `UND_ERR_INVALID_ARG`),也**不覆盖 DSH 自带 http-proxy 的路由 Agent**——而是直接对每个
* 已存在的槽位用 Proxy 包一层 `dispatch`,往请求参数补上 `headersTimeout` / `bodyTimeout`
* (若 `.2` 和 `.1` 指向同一个底层对象则复用同一个 Proxy;调用方已显式传入的超时原样尊重)。
* 撤销时按槽位直接还原原始对象,零新对象创建。
*
* 全局 dispatcher 是 fetch 第一次被**调用**时才建的(仅引用 `globalThis.fetch` 不会),
* 插件启动时可能还没有;仅在需要启用超时覆盖且两个槽位都为空时用 `fetch('data:,')` 触发初始化,不碰网络。
*
* @module @ypuddin-neko/ypuddin-dsh-tools/fetch-timeout
*/
/** setTimeout 的上限;超过会被 Node 当 1ms 处理,超时反而立刻触发。 */
const MAX_TIMER_DELAY_MS = 2147483647;
const DISPATCHER_SLOTS = [Symbol.for("undici.globalDispatcher.2"), Symbol.for("undici.globalDispatcher.1")];
/** 标在包装对象上,识别"当前全局是不是我们包的",以及包的是多少毫秒。 */
const WRAPPED_MS = Symbol.for("ypuddin.fetchTimeout.ms");
const WRAPPED_INNER = Symbol.for("ypuddin.fetchTimeout.inner");
const globals = globalThis;
function isDispatcher(value) {
	return typeof value === "object" && value !== null && typeof value.dispatch === "function";
}
function isWrapped(value) {
	return isDispatcher(value) && typeof value[WRAPPED_MS] === "number";
}
function wrap(inner, timeoutMs) {
	const dispatch = (options, handler) => {
		const next = options !== null && typeof options === "object" ? {
			...options,
			headersTimeout: options.headersTimeout ?? timeoutMs,
			bodyTimeout: options.bodyTimeout ?? timeoutMs
		} : options;
		return inner.dispatch(next, handler);
	};
	return new Proxy(inner, {
		get(target, property, _receiver) {
			if (property === "dispatch") return dispatch;
			if (property === WRAPPED_MS) return timeoutMs;
			if (property === WRAPPED_INNER) return inner;
			if (property === "constructor") return target.constructor;
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
		has(target, property) {
			return property === WRAPPED_MS || property === WRAPPED_INNER || Reflect.has(target, property);
		}
	});
}
function activeSlots() {
	const found = [];
	for (const slot of DISPATCHER_SLOTS) {
		const value = globals[slot];
		if (isDispatcher(value)) found.push([slot, value]);
	}
	return found;
}
async function ensureGlobalDispatchers() {
	const present = activeSlots();
	if (present.length > 0) return present;
	try {
		await fetch("data:,");
	} catch {}
	return activeSlots();
}
/**
* 让 Node fetch 的响应头 / 正文超时跟「模型超时」走。
* @param timeoutMs - 毫秒;`undefined` 表示撤销覆盖、恢复被包住的原 dispatcher。
* @returns 本次实际做了什么,给日志用。
*/
async function applyFetchTimeout(timeoutMs) {
	if (timeoutMs === void 0) {
		let restored = false;
		for (const slot of DISPATCHER_SLOTS) {
			const current = globals[slot];
			if (!isWrapped(current)) continue;
			try {
				globals[slot] = current[WRAPPED_INNER];
				restored = true;
			} catch {}
		}
		return restored ? "restored" : "unchanged";
	}
	const slots = await ensureGlobalDispatchers();
	if (slots.length === 0) return "unavailable";
	const ms = Math.min(Math.max(1, Math.floor(timeoutMs)), MAX_TIMER_DELAY_MS);
	if (slots.every(([, current]) => isWrapped(current) && current[WRAPPED_MS] === ms)) return "unchanged";
	const reused = /* @__PURE__ */ new Map();
	let hadWrapped = false;
	let wrote = false;
	for (const [slot, current] of slots) {
		const wrappedBefore = isWrapped(current);
		if (wrappedBefore) hadWrapped = true;
		const inner = wrappedBefore ? current[WRAPPED_INNER] : current;
		let next = reused.get(inner);
		if (next === void 0) {
			next = wrap(inner, ms);
			reused.set(inner, next);
		}
		try {
			globals[slot] = next;
			wrote = true;
		} catch {}
	}
	if (!wrote) return "unavailable";
	return hadWrapped ? "updated" : "installed";
}
//#endregion
//#region src/native-optimize.ts
/**
* 原生功能优化 — host side of the `uiOptimize` feature: while it is on, pin
* DSH's directory picker to the upstream `browse` pair (in-page dialog +
* filesystem primitives) instead of the auto-composed native OS chooser. The
* native dialog opens on the HOST display — a remote (远程访问) browser fires
* `host.pickDirectory` and then waits forever in front of nothing. The browse
* pair serves local and remote clients alike.
*
* Implemented as cordis.patch.yml surgery, the route upstream itself blesses
* ("Mount -native or -browse directly in an overlay to pin the interaction"):
* disable the base `directory-picker` row (the auto chooser, which mounts the
* native pair) and insert the browse backend + browse UI surface as our own
* rows. Turning the feature off removes exactly the rows this feature wrote.
* The loader hot-reloads patch edits; the swap is applied idempotently at
* plugin boot and on every settings change.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/native-optimize
*/
/** Base row id of the auto directory-picker chooser (dsh-web-app bundle). */
const AUTO_ID = "directory-picker";
/** Our insert row ids (yp- prefix marks them as this feature's property). */
const HOST_ID = "yp-picker-browse";
/** Legacy 0.2.x client insert id — 0.3.0 web-app mounts ui-directory-picker-browse unconditionally, so we only clean it up. */
const LEGACY_UI_ID = "yp-picker-browse-ui";
/** The upstream browse backend (the matching browse surface Factory is always loaded by web-app 0.3.0+). */
const HOST_PKG = "@deepseek-ai/dsh-host-directory-picker-browse";
/** Base row id of the local attachment store whose image caps we widen. */
const ATTACHMENT_ID = "attachment-local";
/** Base row id of the web glue that opens the default browser at startup. */
const WEB_RUNTIME_ID = "web-runtime";
/** Whether a row is our auto-open override for `web-runtime`. */
function isAutoOpenRow(row) {
	if (typeof row !== "object" || row === null) return false;
	const r = row;
	return r.id === WEB_RUNTIME_ID && !("name" in r) && !("insert" in r) && typeof r.config === "object" && r.config !== null && r.config.openBrowser === false;
}
/**
* Bring the patch file to the desired auto-open state. `on` writes a
* `web-runtime` config override with `openBrowser: false` — a patch replaces
* the row's whole config, so the bundle row's other keys are restated
* verbatim, including the `!!js` startup expression for `publicUrl`.
* Trust authorities are owned by `webStartup` and `connection` in 0.2.1. `off`
* removes exactly our row; the bundle default (open, honoring `--no-open`)
* returns. Effective on the next `dsh web` launch.
* @param on - true → never auto-open; false → stock behavior restored.
*/
async function applyAutoOpenSwap(ctx, on, isDisposed) {
	await afterConfigChange(async () => {
		if (isDisposed()) return;
		try {
			if (!reconcileAutoOpenPatch(await readPatch(), on)) return;
		} catch {}
		await withPatchLock(async () => {
			if (isDisposed()) return;
			const doc = await readPatch();
			if (reconcileAutoOpenPatch(doc, on)) await writePatch(doc.toString());
		});
	}, ctx);
}
function reconcileAutoOpenPatch(doc, on) {
	const changed = setOwnedConfigOverride(doc, WEB_RUNTIME_ID, "ypuddin-dsh-tools: no auto-open", on ? { openBrowser: false } : void 0, (row) => isAutoOpenRow(row) && Object.keys(row).length === 2 && JSON.stringify(row.config) === JSON.stringify({
		openBrowser: false,
		printUrl: true,
		surfaceContext: true,
		trustedHosts: "ctx.webStartup.trustedHosts"
	}), {
		printUrl: true,
		surfaceContext: true,
		publicUrl: "ctx.webStartup.publicUrl"
	});
	if (changed && isSeq(doc.contents)) for (const node of doc.contents.items) {
		if (!isMap(node) || !node.commentBefore?.includes("ypuddin-dsh-tools: no auto-open")) continue;
		const config = node.get("config");
		const publicUrl = isMap(config) ? config.get("publicUrl", true) : void 0;
		if (isScalar(publicUrl) && publicUrl.value === "ctx.webStartup.publicUrl") publicUrl.tag = "!!js";
	}
	return changed;
}
/** A plain `{id, disabled}` toggle row for `id` (same shape 插件管理 writes). */
function isToggleRow(row, id) {
	if (typeof row !== "object" || row === null) return false;
	const r = row;
	return r.id === id && "disabled" in r && !("config" in r) && !("insert" in r) && !("name" in r);
}
/** Whether a row is one of our `{insert: [{id}]}` rows. */
function isOwnInsert(row, id) {
	if (typeof row !== "object" || row === null) return false;
	const inserts = row.insert;
	return Array.isArray(inserts) && inserts.some((e) => e.id === id);
}
const PICKER_OWNER = "ypuddin-dsh-tools: directory picker";
function hasLegacyPickerRows(doc) {
	const seq = doc.contents;
	if (!isSeq(seq)) return false;
	const rows = doc.toJS();
	if (!Array.isArray(rows)) return false;
	return rows.some((row, index) => {
		const node = seq.items[index];
		return !(isMap(node) && node.commentBefore?.includes(PICKER_OWNER) === true) && (isOwnInsert(row, HOST_ID) || isOwnInsert(row, LEGACY_UI_ID));
	});
}
function reconcilePickerStep(doc, on, step, legacyOverride) {
	const seq = doc.contents;
	if (!isSeq(seq)) throw new Error("cordis.patch.yml 的根不是列表,无法自动编辑");
	const rows = doc.toJS();
	if (!Array.isArray(rows)) throw new Error("cordis.patch.yml 解析结果不是列表");
	let changed = false;
	const marked = (index) => {
		const node = seq.items[index];
		return isMap(node) && node.commentBefore?.includes(PICKER_OWNER) === true;
	};
	const legacy = legacyOverride ?? rows.some((row, index) => !marked(index) && (isOwnInsert(row, HOST_ID) || isOwnInsert(row, LEGACY_UI_ID)));
	const append = (value) => {
		const node = doc.createNode(value);
		node.commentBefore = ` ${PICKER_OWNER}`;
		seq.add(node);
	};
	const removeInserts = (ids) => {
		for (let i = rows.length - 1; i >= 0; i--) {
			const node = seq.items[i];
			const inserts = isMap(node) ? node.get("insert") : void 0;
			if (!isSeq(inserts)) continue;
			for (let j = inserts.items.length - 1; j >= 0; j--) {
				const child = inserts.items[j];
				if (isMap(child) && ids.includes(String(child.get("id")))) {
					inserts.delete(j);
					changed = true;
				}
			}
			if (inserts.items.length === 0) doc.deleteIn([i]);
		}
	};
	if (on) {
		if (step === "unload") {
			removeInserts([LEGACY_UI_ID]);
			if (!rows.some((r) => isToggleRow(r, AUTO_ID) && r.disabled === true)) {
				append({
					id: AUTO_ID,
					disabled: true
				});
				changed = true;
			}
		} else if (!rows.some((r) => isOwnInsert(r, HOST_ID))) {
			append({ insert: [{
				id: HOST_ID,
				name: HOST_PKG
			}] });
			changed = true;
		}
	} else if (step === "unload") removeInserts([HOST_ID, LEGACY_UI_ID]);
	else for (let i = rows.length - 1; i >= 0; i--) {
		const row = rows[i];
		if (isToggleRow(row, AUTO_ID) && row.disabled === true && (marked(i) || legacy)) {
			doc.deleteIn([i]);
			changed = true;
		}
	}
	return changed;
}
/**
* Bring the patch file to the desired picker composition. Idempotent: writes
* only when a row is actually missing/superfluous, so boot-time syncs do not
* churn the loader's file watcher.
* @param on - true → browse pair composed; false → stock auto/native restored.
*/
function reconcilePickerPatch(doc, on) {
	const legacy = hasLegacyPickerRows(doc);
	const unloaded = reconcilePickerStep(doc, on, "unload", legacy);
	const mounted = reconcilePickerStep(doc, on, "mount", legacy);
	return unloaded || mounted;
}
async function applyPickerSwap(ctx, on, isDisposed) {
	await afterConfigChange(async () => {
		if (isDisposed()) return;
		try {
			if (!reconcilePickerPatch(await readPatch(), on)) return;
		} catch {}
		const hmr = ctx.get("hmr");
		const canReconcile = typeof hmr?.runExclusive === "function" && typeof hmr?.reconcileProfile === "function";
		await withPatchLock(async () => {
			if (isDisposed()) return;
			const run = async () => {
				if (isDisposed()) return;
				const doc = await readPatch();
				if (!canReconcile) {
					if (reconcilePickerPatch(doc, on)) await writePatch(doc.toString());
					return;
				}
				const legacy = hasLegacyPickerRows(doc);
				if (reconcilePickerStep(doc, on, "unload", legacy)) {
					await writePatch(doc.toString());
					await hmr.reconcileProfile();
				}
				if (reconcilePickerStep(doc, on, "mount", legacy)) {
					await writePatch(doc.toString());
					await hmr.reconcileProfile();
				}
			};
			await (canReconcile ? hmr.runExclusive(run) : run());
		});
	}, ctx);
}
/** Whether a row is our image-limit override for `attachment-local`. */
function isImageLimitRow(row) {
	if (typeof row !== "object" || row === null) return false;
	const r = row;
	return r.id === ATTACHMENT_ID && !("name" in r) && !("insert" in r) && typeof r.config === "object" && r.config !== null && "maxImageBytes" in r.config;
}
/**
* Bring the patch file to the desired image-limit override. `mb === 0` removes
* our override (DSH's 3.5MB default returns); `mb > 0` writes/updates a
* `{ id: attachment-local, config }` row raising the single-image byte cap and
* relaxing the pixel/dimension/aggregate caps that would otherwise still
* reject a large photo. Idempotent (skips a write when already correct).
* @param mb - single-image cap in MB, or 0 to restore the default.
*/
async function applyImageLimit(ctx, mb, isDisposed) {
	const bytes = Math.round(mb * 1024 * 1024);
	const applyTo = (doc) => setOwnedConfigOverride(doc, ATTACHMENT_ID, "ypuddin-dsh-tools: image limits", mb > 0 ? {
		maxImageBytes: bytes,
		maxImageDimension: 65535,
		maxImagePixels: 5e8,
		maxMessageImageBytes: Math.max(209715200, bytes),
		normalizedImageMaxDimension: 65535,
		normalizedImageMaxBytes: bytes,
		normalizedImageMaxPixels: 5e8
	} : void 0, (row) => {
		if (!isImageLimitRow(row) || Object.keys(row).length !== 2) return false;
		const cfg = row.config;
		const dim = cfg.maxImageDimension;
		const imgBytes = Number(cfg.maxImageBytes);
		return Object.keys(cfg).length === 7 && (dim === 6e4 || dim === 65535) && cfg.maxImagePixels === 5e8 && cfg.normalizedImageMaxDimension === dim && cfg.normalizedImageMaxPixels === 5e8 && cfg.normalizedImageMaxBytes === cfg.maxImageBytes && (cfg.maxMessageImageBytes === Math.max(104857600, imgBytes * 4) || cfg.maxMessageImageBytes === Math.max(209715200, imgBytes));
	});
	await afterConfigChange(async () => {
		if (isDisposed()) return;
		try {
			if (!applyTo(await readPatch())) return;
		} catch {}
		await withPatchLock(async () => {
			if (isDisposed()) return;
			const doc = await readPatch();
			if (applyTo(doc)) await writePatch(doc.toString());
		});
	}, ctx);
}
/**
* Watch `uiOptimize` (picker composition) and `imageMaxMb` (image caps), and
* keep the patch file in sync with both. Each maintains its own last-value
* guard; the shared chain serializes every write so fast toggles cannot
* interleave two writers.
* @param scope - the toolbox settings scope.
* @returns the watcher disposer.
*/
/** 两个 LLM 适配器各自的 settings 命名空间(installSettingsSection 热应用)。 */
const NS_DEEPSEEK = settingsNamespace("llm-deepseek");
const NS_PIAI$1 = settingsNamespace("llm-pi-ai");
/** 秒 → 毫秒,钉在 setTimeout 上限内(超过会被 Node 当 1ms,超时反而立刻触发)。 */
function timeoutMsOf(seconds) {
	return seconds > 0 ? Math.min(Math.floor(seconds * 1e3), MAX_TIMER_DELAY_MS) : void 0;
}
/**
* 把「模型超时」同时打穿三层(见 fetch-timeout.ts 头注释的分层说明),0 = 全部撤销:
*   1. 两个 LLM 适配器的流空闲看门狗 `streamIdleTimeoutMs`(llm-deepseek 顶层字段,
*      llm-pi-ai 每个 provider 一份);
*   2. llm-pi-ai 每个 provider 的 `timeoutMs`——OpenAI SDK 的请求超时,默认 600s,只盖
*      "发出请求到收到响应头";llm-deepseek 自带 fetch + SSE,没有这一层;
*   3. Node fetch(undici)的响应头 / 正文超时,默认各 300s——本地模型预填超过 300s 时
*      实际掐断请求的就是它,前两层放多宽都没用。
* 前两层走 settings.mutate 路径编辑——受适配器 schema 校验、installSettingsSection
* 热应用,请求级即时生效,不碰其他字段；撤销时根据恢复记录还原此前值。
* @param namespaces - 当前模型适配器配置。
* @param seconds - 超时秒数;0 表示撤销本插件覆盖。
* @param previousLedger - 上次写入的值与其原始值。
*/
function planTimeoutOverrides(namespaces, seconds, previousLedger) {
	const ms = timeoutMsOf(seconds);
	const ledger = { ...previousLedger };
	const operations = {};
	const fields = [];
	if (namespaces[NS_DEEPSEEK]) fields.push({
		ns: NS_DEEPSEEK,
		path: ["streamIdleTimeoutMs"],
		current: namespaces[NS_DEEPSEEK].streamIdleTimeoutMs
	});
	const providers = namespaces[NS_PIAI$1]?.providers ?? {};
	for (const [provider, values] of Object.entries(providers)) {
		if (parseEffortRoute(provider) !== void 0) continue;
		for (const key of ["streamIdleTimeoutMs", "timeoutMs"]) fields.push({
			ns: NS_PIAI$1,
			path: [
				"providers",
				provider,
				key
			],
			current: values[key]
		});
	}
	for (const field of fields) {
		const key = JSON.stringify([field.ns, ...field.path]), owned = ledger[key];
		let op;
		if (ms !== void 0) {
			ledger[key] = {
				previous: owned && field.current === owned.written ? owned.previous : typeof field.current === "number" ? field.current : null,
				written: ms
			};
			if (field.current !== ms) op = {
				op: "set",
				path: field.path,
				value: ms
			};
		} else if (owned) {
			if (field.current === owned.written) op = owned.previous === null ? {
				op: "unset",
				path: field.path
			} : {
				op: "set",
				path: field.path,
				value: owned.previous
			};
			delete ledger[key];
		}
		if (op) (operations[field.ns] ??= []).push(op);
	}
	return {
		ledger,
		operations
	};
}
async function applyLlmIdleTimeout(ctx, scope, seconds, isDisposed) {
	const ms = timeoutMsOf(seconds);
	const namespaces = Object.fromEntries([NS_DEEPSEEK, NS_PIAI$1].flatMap((ns) => {
		const value = readSettingsNamespace(ctx, ns);
		return value === void 0 ? [] : [[ns, value]];
	}));
	const previous = scope.get().llmTimeoutManaged ?? {};
	const { ledger, operations } = planTimeoutOverrides(namespaces, seconds, previous);
	const changed = JSON.stringify(ledger) !== JSON.stringify(previous);
	if (ms !== void 0 && changed) await scope.update({ llmTimeoutManaged: ledger });
	for (const [ns, ops] of Object.entries(operations)) await mutateSettingsNamespace(ctx, ns, ops);
	if (ms === void 0 && changed) await scope.update({ llmTimeoutManaged: ledger });
	if (isDisposed()) return;
	if (await applyFetchTimeout(ms) === "unavailable") console.warn("[ypuddin-dsh-tools] 模型超时:拿不到 Node fetch 的全局 dispatcher,响应头 / 正文超时仍是 undici 默认 300s");
}
/** 覆盖生效中且某 provider 还没盖到章(新添加的),需要补写。 */
function piAiNeedsStamp(ctx, seconds) {
	const ms = timeoutMsOf(seconds);
	if (ms === void 0) return false;
	const pi = readSettingsNamespace(ctx, NS_PIAI$1);
	return Object.entries(pi?.providers ?? {}).some(([id, p]) => parseEffortRoute(id) === void 0 && (p.streamIdleTimeoutMs !== ms || p.timeoutMs !== ms));
}
function installNativeOptimize(ctx, scope) {
	let disposed = false;
	let lastPicker;
	let lastImageMb;
	let lastNoOpen;
	let lastTimeoutSec;
	let chain = Promise.resolve();
	const enqueue = (op, label) => {
		chain = chain.then(async () => {
			if (!disposed) await op();
		}).catch((error) => {
			console.warn(`[ypuddin-dsh-tools] ${label}失败:`, error);
		});
	};
	const sync = () => {
		const value = scope.get();
		const picker = value.uiOptimize === true;
		if (picker !== lastPicker) {
			lastPicker = picker;
			enqueue(() => applyPickerSwap(ctx, picker, () => disposed), "目录选择器组装切换");
		}
		const mb = picker && typeof value.imageMaxMb === "number" ? value.imageMaxMb : 0;
		if (mb !== lastImageMb) {
			lastImageMb = mb;
			enqueue(() => applyImageLimit(ctx, mb, () => disposed), "图片上限切换");
		}
		const noOpen = picker && value.optNoAutoOpen === true;
		if (noOpen !== lastNoOpen) {
			lastNoOpen = noOpen;
			enqueue(() => applyAutoOpenSwap(ctx, noOpen, () => disposed), "启动自动开浏览器切换");
		}
		const timeoutSec = picker && typeof value.llmIdleTimeoutSec === "number" ? value.llmIdleTimeoutSec : 0;
		if (timeoutSec !== lastTimeoutSec) {
			lastTimeoutSec = timeoutSec;
			enqueue(() => applyLlmIdleTimeout(ctx, scope, timeoutSec, () => disposed), "模型超时覆盖");
		}
	};
	const unwatch = scope.watch(() => {
		sync();
	});
	const unlisten = ctx.on("settings/document-updated", (ns) => {
		if (ns !== NS_PIAI$1 || lastTimeoutSec === void 0 || !piAiNeedsStamp(ctx, lastTimeoutSec)) return;
		const sec = lastTimeoutSec;
		enqueue(() => applyLlmIdleTimeout(ctx, scope, sec, () => disposed), "新 provider 超时补章");
	});
	sync();
	return () => {
		disposed = true;
		unwatch();
		unlisten();
		chain.finally(() => applyFetchTimeout(void 0)).catch(() => void 0);
	};
}
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/chunkstream.js
var require_chunkstream = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let util$5 = __require("util");
	let Stream$2 = __require("stream");
	let ChunkStream = module.exports = function() {
		Stream$2.call(this);
		this._buffers = [];
		this._buffered = 0;
		this._reads = [];
		this._paused = false;
		this._encoding = "utf8";
		this.writable = true;
	};
	util$5.inherits(ChunkStream, Stream$2);
	ChunkStream.prototype.read = function(length, callback) {
		this._reads.push({
			length: Math.abs(length),
			allowLess: length < 0,
			func: callback
		});
		process.nextTick(function() {
			this._process();
			if (this._paused && this._reads && this._reads.length > 0) {
				this._paused = false;
				this.emit("drain");
			}
		}.bind(this));
	};
	ChunkStream.prototype.write = function(data, encoding) {
		if (!this.writable) {
			this.emit("error", /* @__PURE__ */ new Error("Stream not writable"));
			return false;
		}
		let dataBuffer;
		if (Buffer.isBuffer(data)) dataBuffer = data;
		else dataBuffer = Buffer.from(data, encoding || this._encoding);
		this._buffers.push(dataBuffer);
		this._buffered += dataBuffer.length;
		this._process();
		if (this._reads && this._reads.length === 0) this._paused = true;
		return this.writable && !this._paused;
	};
	ChunkStream.prototype.end = function(data, encoding) {
		if (data) this.write(data, encoding);
		this.writable = false;
		if (!this._buffers) return;
		if (this._buffers.length === 0) this._end();
		else {
			this._buffers.push(null);
			this._process();
		}
	};
	ChunkStream.prototype.destroySoon = ChunkStream.prototype.end;
	ChunkStream.prototype._end = function() {
		if (this._reads.length > 0) this.emit("error", /* @__PURE__ */ new Error("Unexpected end of input"));
		this.destroy();
	};
	ChunkStream.prototype.destroy = function() {
		if (!this._buffers) return;
		this.writable = false;
		this._reads = null;
		this._buffers = null;
		this.emit("close");
	};
	ChunkStream.prototype._processReadAllowingLess = function(read) {
		this._reads.shift();
		let smallerBuf = this._buffers[0];
		if (smallerBuf.length > read.length) {
			this._buffered -= read.length;
			this._buffers[0] = smallerBuf.slice(read.length);
			read.func.call(this, smallerBuf.slice(0, read.length));
		} else {
			this._buffered -= smallerBuf.length;
			this._buffers.shift();
			read.func.call(this, smallerBuf);
		}
	};
	ChunkStream.prototype._processRead = function(read) {
		this._reads.shift();
		let pos = 0;
		let count = 0;
		let data = Buffer.alloc(read.length);
		while (pos < read.length) {
			let buf = this._buffers[count++];
			let len = Math.min(buf.length, read.length - pos);
			buf.copy(data, pos, 0, len);
			pos += len;
			if (len !== buf.length) this._buffers[--count] = buf.slice(len);
		}
		if (count > 0) this._buffers.splice(0, count);
		this._buffered -= read.length;
		read.func.call(this, data);
	};
	ChunkStream.prototype._process = function() {
		try {
			while (this._buffered > 0 && this._reads && this._reads.length > 0) {
				let read = this._reads[0];
				if (read.allowLess) this._processReadAllowingLess(read);
				else if (this._buffered >= read.length) this._processRead(read);
				else break;
			}
			if (this._buffers && !this.writable) this._end();
		} catch (ex) {
			this.emit("error", ex);
		}
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/interlace.js
var require_interlace = /* @__PURE__ */ __commonJSMin(((exports) => {
	let imagePasses = [
		{
			x: [0],
			y: [0]
		},
		{
			x: [4],
			y: [0]
		},
		{
			x: [0, 4],
			y: [4]
		},
		{
			x: [2, 6],
			y: [0, 4]
		},
		{
			x: [
				0,
				2,
				4,
				6
			],
			y: [2, 6]
		},
		{
			x: [
				1,
				3,
				5,
				7
			],
			y: [
				0,
				2,
				4,
				6
			]
		},
		{
			x: [
				0,
				1,
				2,
				3,
				4,
				5,
				6,
				7
			],
			y: [
				1,
				3,
				5,
				7
			]
		}
	];
	exports.getImagePasses = function(width, height) {
		let images = [];
		let xLeftOver = width % 8;
		let yLeftOver = height % 8;
		let xRepeats = (width - xLeftOver) / 8;
		let yRepeats = (height - yLeftOver) / 8;
		for (let i = 0; i < imagePasses.length; i++) {
			let pass = imagePasses[i];
			let passWidth = xRepeats * pass.x.length;
			let passHeight = yRepeats * pass.y.length;
			for (let j = 0; j < pass.x.length; j++) if (pass.x[j] < xLeftOver) passWidth++;
			else break;
			for (let j = 0; j < pass.y.length; j++) if (pass.y[j] < yLeftOver) passHeight++;
			else break;
			if (passWidth > 0 && passHeight > 0) images.push({
				width: passWidth,
				height: passHeight,
				index: i
			});
		}
		return images;
	};
	exports.getInterlaceIterator = function(width) {
		return function(x, y, pass) {
			let outerXLeftOver = x % imagePasses[pass].x.length;
			let outerX = (x - outerXLeftOver) / imagePasses[pass].x.length * 8 + imagePasses[pass].x[outerXLeftOver];
			let outerYLeftOver = y % imagePasses[pass].y.length;
			let outerY = (y - outerYLeftOver) / imagePasses[pass].y.length * 8 + imagePasses[pass].y[outerYLeftOver];
			return outerX * 4 + outerY * width * 4;
		};
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/paeth-predictor.js
var require_paeth_predictor = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = function paethPredictor(left, above, upLeft) {
		let paeth = left + above - upLeft;
		let pLeft = Math.abs(paeth - left);
		let pAbove = Math.abs(paeth - above);
		let pUpLeft = Math.abs(paeth - upLeft);
		if (pLeft <= pAbove && pLeft <= pUpLeft) return left;
		if (pAbove <= pUpLeft) return above;
		return upLeft;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/filter-parse.js
var require_filter_parse = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let interlaceUtils = require_interlace();
	let paethPredictor = require_paeth_predictor();
	function getByteWidth(width, bpp, depth) {
		let byteWidth = width * bpp;
		if (depth !== 8) byteWidth = Math.ceil(byteWidth / (8 / depth));
		return byteWidth;
	}
	let Filter = module.exports = function(bitmapInfo, dependencies) {
		let width = bitmapInfo.width;
		let height = bitmapInfo.height;
		let interlace = bitmapInfo.interlace;
		let bpp = bitmapInfo.bpp;
		let depth = bitmapInfo.depth;
		this.read = dependencies.read;
		this.write = dependencies.write;
		this.complete = dependencies.complete;
		this._imageIndex = 0;
		this._images = [];
		if (interlace) {
			let passes = interlaceUtils.getImagePasses(width, height);
			for (let i = 0; i < passes.length; i++) this._images.push({
				byteWidth: getByteWidth(passes[i].width, bpp, depth),
				height: passes[i].height,
				lineIndex: 0
			});
		} else this._images.push({
			byteWidth: getByteWidth(width, bpp, depth),
			height,
			lineIndex: 0
		});
		if (depth === 8) this._xComparison = bpp;
		else if (depth === 16) this._xComparison = bpp * 2;
		else this._xComparison = 1;
	};
	Filter.prototype.start = function() {
		this.read(this._images[this._imageIndex].byteWidth + 1, this._reverseFilterLine.bind(this));
	};
	Filter.prototype._unFilterType1 = function(rawData, unfilteredLine, byteWidth) {
		let xComparison = this._xComparison;
		let xBiggerThan = xComparison - 1;
		for (let x = 0; x < byteWidth; x++) {
			let rawByte = rawData[1 + x];
			let f1Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
			unfilteredLine[x] = rawByte + f1Left;
		}
	};
	Filter.prototype._unFilterType2 = function(rawData, unfilteredLine, byteWidth) {
		let lastLine = this._lastLine;
		for (let x = 0; x < byteWidth; x++) {
			let rawByte = rawData[1 + x];
			let f2Up = lastLine ? lastLine[x] : 0;
			unfilteredLine[x] = rawByte + f2Up;
		}
	};
	Filter.prototype._unFilterType3 = function(rawData, unfilteredLine, byteWidth) {
		let xComparison = this._xComparison;
		let xBiggerThan = xComparison - 1;
		let lastLine = this._lastLine;
		for (let x = 0; x < byteWidth; x++) {
			let rawByte = rawData[1 + x];
			let f3Up = lastLine ? lastLine[x] : 0;
			let f3Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
			let f3Add = Math.floor((f3Left + f3Up) / 2);
			unfilteredLine[x] = rawByte + f3Add;
		}
	};
	Filter.prototype._unFilterType4 = function(rawData, unfilteredLine, byteWidth) {
		let xComparison = this._xComparison;
		let xBiggerThan = xComparison - 1;
		let lastLine = this._lastLine;
		for (let x = 0; x < byteWidth; x++) {
			let rawByte = rawData[1 + x];
			let f4Up = lastLine ? lastLine[x] : 0;
			let f4Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
			let f4UpLeft = x > xBiggerThan && lastLine ? lastLine[x - xComparison] : 0;
			let f4Add = paethPredictor(f4Left, f4Up, f4UpLeft);
			unfilteredLine[x] = rawByte + f4Add;
		}
	};
	Filter.prototype._reverseFilterLine = function(rawData) {
		let filter = rawData[0];
		let unfilteredLine;
		let currentImage = this._images[this._imageIndex];
		let byteWidth = currentImage.byteWidth;
		if (filter === 0) unfilteredLine = rawData.slice(1, byteWidth + 1);
		else {
			unfilteredLine = Buffer.alloc(byteWidth);
			switch (filter) {
				case 1:
					this._unFilterType1(rawData, unfilteredLine, byteWidth);
					break;
				case 2:
					this._unFilterType2(rawData, unfilteredLine, byteWidth);
					break;
				case 3:
					this._unFilterType3(rawData, unfilteredLine, byteWidth);
					break;
				case 4:
					this._unFilterType4(rawData, unfilteredLine, byteWidth);
					break;
				default: throw new Error("Unrecognised filter type - " + filter);
			}
		}
		this.write(unfilteredLine);
		currentImage.lineIndex++;
		if (currentImage.lineIndex >= currentImage.height) {
			this._lastLine = null;
			this._imageIndex++;
			currentImage = this._images[this._imageIndex];
		} else this._lastLine = unfilteredLine;
		if (currentImage) this.read(currentImage.byteWidth + 1, this._reverseFilterLine.bind(this));
		else {
			this._lastLine = null;
			this.complete();
		}
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/filter-parse-async.js
var require_filter_parse_async = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let util$4 = __require("util");
	let ChunkStream = require_chunkstream();
	let Filter = require_filter_parse();
	let FilterAsync = module.exports = function(bitmapInfo) {
		ChunkStream.call(this);
		let buffers = [];
		let that = this;
		this._filter = new Filter(bitmapInfo, {
			read: this.read.bind(this),
			write: function(buffer) {
				buffers.push(buffer);
			},
			complete: function() {
				that.emit("complete", Buffer.concat(buffers));
			}
		});
		this._filter.start();
	};
	util$4.inherits(FilterAsync, ChunkStream);
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/constants.js
var require_constants = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = {
		PNG_SIGNATURE: [
			137,
			80,
			78,
			71,
			13,
			10,
			26,
			10
		],
		TYPE_IHDR: 1229472850,
		TYPE_IEND: 1229278788,
		TYPE_IDAT: 1229209940,
		TYPE_PLTE: 1347179589,
		TYPE_tRNS: 1951551059,
		TYPE_gAMA: 1732332865,
		COLORTYPE_GRAYSCALE: 0,
		COLORTYPE_PALETTE: 1,
		COLORTYPE_COLOR: 2,
		COLORTYPE_ALPHA: 4,
		COLORTYPE_PALETTE_COLOR: 3,
		COLORTYPE_COLOR_ALPHA: 6,
		COLORTYPE_TO_BPP_MAP: {
			0: 1,
			2: 3,
			3: 1,
			4: 2,
			6: 4
		},
		GAMMA_DIVISION: 1e5
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/crc.js
var require_crc = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let crcTable = [];
	(function() {
		for (let i = 0; i < 256; i++) {
			let currentCrc = i;
			for (let j = 0; j < 8; j++) if (currentCrc & 1) currentCrc = 3988292384 ^ currentCrc >>> 1;
			else currentCrc = currentCrc >>> 1;
			crcTable[i] = currentCrc;
		}
	})();
	let CrcCalculator = module.exports = function() {
		this._crc = -1;
	};
	CrcCalculator.prototype.write = function(data) {
		for (let i = 0; i < data.length; i++) this._crc = crcTable[(this._crc ^ data[i]) & 255] ^ this._crc >>> 8;
		return true;
	};
	CrcCalculator.prototype.crc32 = function() {
		return this._crc ^ -1;
	};
	CrcCalculator.crc32 = function(buf) {
		let crc = -1;
		for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 255] ^ crc >>> 8;
		return crc ^ -1;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/parser.js
var require_parser = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let constants = require_constants();
	let CrcCalculator = require_crc();
	let Parser = module.exports = function(options, dependencies) {
		this._options = options;
		options.checkCRC = options.checkCRC !== false;
		this._hasIHDR = false;
		this._hasIEND = false;
		this._emittedHeadersFinished = false;
		this._palette = [];
		this._colorType = 0;
		this._chunks = {};
		this._chunks[constants.TYPE_IHDR] = this._handleIHDR.bind(this);
		this._chunks[constants.TYPE_IEND] = this._handleIEND.bind(this);
		this._chunks[constants.TYPE_IDAT] = this._handleIDAT.bind(this);
		this._chunks[constants.TYPE_PLTE] = this._handlePLTE.bind(this);
		this._chunks[constants.TYPE_tRNS] = this._handleTRNS.bind(this);
		this._chunks[constants.TYPE_gAMA] = this._handleGAMA.bind(this);
		this.read = dependencies.read;
		this.error = dependencies.error;
		this.metadata = dependencies.metadata;
		this.gamma = dependencies.gamma;
		this.transColor = dependencies.transColor;
		this.palette = dependencies.palette;
		this.parsed = dependencies.parsed;
		this.inflateData = dependencies.inflateData;
		this.finished = dependencies.finished;
		this.simpleTransparency = dependencies.simpleTransparency;
		this.headersFinished = dependencies.headersFinished || function() {};
	};
	Parser.prototype.start = function() {
		this.read(constants.PNG_SIGNATURE.length, this._parseSignature.bind(this));
	};
	Parser.prototype._parseSignature = function(data) {
		let signature = constants.PNG_SIGNATURE;
		for (let i = 0; i < signature.length; i++) if (data[i] !== signature[i]) {
			this.error(/* @__PURE__ */ new Error("Invalid file signature"));
			return;
		}
		this.read(8, this._parseChunkBegin.bind(this));
	};
	Parser.prototype._parseChunkBegin = function(data) {
		let length = data.readUInt32BE(0);
		let type = data.readUInt32BE(4);
		let name = "";
		for (let i = 4; i < 8; i++) name += String.fromCharCode(data[i]);
		let ancillary = Boolean(data[4] & 32);
		if (!this._hasIHDR && type !== constants.TYPE_IHDR) {
			this.error(/* @__PURE__ */ new Error("Expected IHDR on beggining"));
			return;
		}
		this._crc = new CrcCalculator();
		this._crc.write(Buffer.from(name));
		if (this._chunks[type]) return this._chunks[type](length);
		if (!ancillary) {
			this.error(/* @__PURE__ */ new Error("Unsupported critical chunk type " + name));
			return;
		}
		this.read(length + 4, this._skipChunk.bind(this));
	};
	Parser.prototype._skipChunk = function() {
		this.read(8, this._parseChunkBegin.bind(this));
	};
	Parser.prototype._handleChunkEnd = function() {
		this.read(4, this._parseChunkEnd.bind(this));
	};
	Parser.prototype._parseChunkEnd = function(data) {
		let fileCrc = data.readInt32BE(0);
		let calcCrc = this._crc.crc32();
		if (this._options.checkCRC && calcCrc !== fileCrc) {
			this.error(/* @__PURE__ */ new Error("Crc error - " + fileCrc + " - " + calcCrc));
			return;
		}
		if (!this._hasIEND) this.read(8, this._parseChunkBegin.bind(this));
	};
	Parser.prototype._handleIHDR = function(length) {
		this.read(length, this._parseIHDR.bind(this));
	};
	Parser.prototype._parseIHDR = function(data) {
		this._crc.write(data);
		let width = data.readUInt32BE(0);
		let height = data.readUInt32BE(4);
		let depth = data[8];
		let colorType = data[9];
		let compr = data[10];
		let filter = data[11];
		let interlace = data[12];
		if (depth !== 8 && depth !== 4 && depth !== 2 && depth !== 1 && depth !== 16) {
			this.error(/* @__PURE__ */ new Error("Unsupported bit depth " + depth));
			return;
		}
		if (!(colorType in constants.COLORTYPE_TO_BPP_MAP)) {
			this.error(/* @__PURE__ */ new Error("Unsupported color type"));
			return;
		}
		if (compr !== 0) {
			this.error(/* @__PURE__ */ new Error("Unsupported compression method"));
			return;
		}
		if (filter !== 0) {
			this.error(/* @__PURE__ */ new Error("Unsupported filter method"));
			return;
		}
		if (interlace !== 0 && interlace !== 1) {
			this.error(/* @__PURE__ */ new Error("Unsupported interlace method"));
			return;
		}
		this._colorType = colorType;
		let bpp = constants.COLORTYPE_TO_BPP_MAP[this._colorType];
		this._hasIHDR = true;
		this.metadata({
			width,
			height,
			depth,
			interlace: Boolean(interlace),
			palette: Boolean(colorType & constants.COLORTYPE_PALETTE),
			color: Boolean(colorType & constants.COLORTYPE_COLOR),
			alpha: Boolean(colorType & constants.COLORTYPE_ALPHA),
			bpp,
			colorType
		});
		this._handleChunkEnd();
	};
	Parser.prototype._handlePLTE = function(length) {
		this.read(length, this._parsePLTE.bind(this));
	};
	Parser.prototype._parsePLTE = function(data) {
		this._crc.write(data);
		let entries = Math.floor(data.length / 3);
		for (let i = 0; i < entries; i++) this._palette.push([
			data[i * 3],
			data[i * 3 + 1],
			data[i * 3 + 2],
			255
		]);
		this.palette(this._palette);
		this._handleChunkEnd();
	};
	Parser.prototype._handleTRNS = function(length) {
		this.simpleTransparency();
		this.read(length, this._parseTRNS.bind(this));
	};
	Parser.prototype._parseTRNS = function(data) {
		this._crc.write(data);
		if (this._colorType === constants.COLORTYPE_PALETTE_COLOR) {
			if (this._palette.length === 0) {
				this.error(/* @__PURE__ */ new Error("Transparency chunk must be after palette"));
				return;
			}
			if (data.length > this._palette.length) {
				this.error(/* @__PURE__ */ new Error("More transparent colors than palette size"));
				return;
			}
			for (let i = 0; i < data.length; i++) this._palette[i][3] = data[i];
			this.palette(this._palette);
		}
		if (this._colorType === constants.COLORTYPE_GRAYSCALE) this.transColor([data.readUInt16BE(0)]);
		if (this._colorType === constants.COLORTYPE_COLOR) this.transColor([
			data.readUInt16BE(0),
			data.readUInt16BE(2),
			data.readUInt16BE(4)
		]);
		this._handleChunkEnd();
	};
	Parser.prototype._handleGAMA = function(length) {
		this.read(length, this._parseGAMA.bind(this));
	};
	Parser.prototype._parseGAMA = function(data) {
		this._crc.write(data);
		this.gamma(data.readUInt32BE(0) / constants.GAMMA_DIVISION);
		this._handleChunkEnd();
	};
	Parser.prototype._handleIDAT = function(length) {
		if (!this._emittedHeadersFinished) {
			this._emittedHeadersFinished = true;
			this.headersFinished();
		}
		this.read(-length, this._parseIDAT.bind(this, length));
	};
	Parser.prototype._parseIDAT = function(length, data) {
		this._crc.write(data);
		if (this._colorType === constants.COLORTYPE_PALETTE_COLOR && this._palette.length === 0) throw new Error("Expected palette not found");
		this.inflateData(data);
		let leftOverLength = length - data.length;
		if (leftOverLength > 0) this._handleIDAT(leftOverLength);
		else this._handleChunkEnd();
	};
	Parser.prototype._handleIEND = function(length) {
		this.read(length, this._parseIEND.bind(this));
	};
	Parser.prototype._parseIEND = function(data) {
		this._crc.write(data);
		this._hasIEND = true;
		this._handleChunkEnd();
		if (this.finished) this.finished();
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/bitmapper.js
var require_bitmapper = /* @__PURE__ */ __commonJSMin(((exports) => {
	let interlaceUtils = require_interlace();
	let pixelBppMapper = [
		function() {},
		function(pxData, data, pxPos, rawPos) {
			if (rawPos === data.length) throw new Error("Ran out of data");
			let pixel = data[rawPos];
			pxData[pxPos] = pixel;
			pxData[pxPos + 1] = pixel;
			pxData[pxPos + 2] = pixel;
			pxData[pxPos + 3] = 255;
		},
		function(pxData, data, pxPos, rawPos) {
			if (rawPos + 1 >= data.length) throw new Error("Ran out of data");
			let pixel = data[rawPos];
			pxData[pxPos] = pixel;
			pxData[pxPos + 1] = pixel;
			pxData[pxPos + 2] = pixel;
			pxData[pxPos + 3] = data[rawPos + 1];
		},
		function(pxData, data, pxPos, rawPos) {
			if (rawPos + 2 >= data.length) throw new Error("Ran out of data");
			pxData[pxPos] = data[rawPos];
			pxData[pxPos + 1] = data[rawPos + 1];
			pxData[pxPos + 2] = data[rawPos + 2];
			pxData[pxPos + 3] = 255;
		},
		function(pxData, data, pxPos, rawPos) {
			if (rawPos + 3 >= data.length) throw new Error("Ran out of data");
			pxData[pxPos] = data[rawPos];
			pxData[pxPos + 1] = data[rawPos + 1];
			pxData[pxPos + 2] = data[rawPos + 2];
			pxData[pxPos + 3] = data[rawPos + 3];
		}
	];
	let pixelBppCustomMapper = [
		function() {},
		function(pxData, pixelData, pxPos, maxBit) {
			let pixel = pixelData[0];
			pxData[pxPos] = pixel;
			pxData[pxPos + 1] = pixel;
			pxData[pxPos + 2] = pixel;
			pxData[pxPos + 3] = maxBit;
		},
		function(pxData, pixelData, pxPos) {
			let pixel = pixelData[0];
			pxData[pxPos] = pixel;
			pxData[pxPos + 1] = pixel;
			pxData[pxPos + 2] = pixel;
			pxData[pxPos + 3] = pixelData[1];
		},
		function(pxData, pixelData, pxPos, maxBit) {
			pxData[pxPos] = pixelData[0];
			pxData[pxPos + 1] = pixelData[1];
			pxData[pxPos + 2] = pixelData[2];
			pxData[pxPos + 3] = maxBit;
		},
		function(pxData, pixelData, pxPos) {
			pxData[pxPos] = pixelData[0];
			pxData[pxPos + 1] = pixelData[1];
			pxData[pxPos + 2] = pixelData[2];
			pxData[pxPos + 3] = pixelData[3];
		}
	];
	function bitRetriever(data, depth) {
		let leftOver = [];
		let i = 0;
		function split() {
			if (i === data.length) throw new Error("Ran out of data");
			let byte = data[i];
			i++;
			let byte8, byte7, byte6, byte5, byte4, byte3, byte2, byte1;
			switch (depth) {
				default: throw new Error("unrecognised depth");
				case 16:
					byte2 = data[i];
					i++;
					leftOver.push((byte << 8) + byte2);
					break;
				case 4:
					byte2 = byte & 15;
					byte1 = byte >> 4;
					leftOver.push(byte1, byte2);
					break;
				case 2:
					byte4 = byte & 3;
					byte3 = byte >> 2 & 3;
					byte2 = byte >> 4 & 3;
					byte1 = byte >> 6 & 3;
					leftOver.push(byte1, byte2, byte3, byte4);
					break;
				case 1:
					byte8 = byte & 1;
					byte7 = byte >> 1 & 1;
					byte6 = byte >> 2 & 1;
					byte5 = byte >> 3 & 1;
					byte4 = byte >> 4 & 1;
					byte3 = byte >> 5 & 1;
					byte2 = byte >> 6 & 1;
					byte1 = byte >> 7 & 1;
					leftOver.push(byte1, byte2, byte3, byte4, byte5, byte6, byte7, byte8);
			}
		}
		return {
			get: function(count) {
				while (leftOver.length < count) split();
				let returner = leftOver.slice(0, count);
				leftOver = leftOver.slice(count);
				return returner;
			},
			resetAfterLine: function() {
				leftOver.length = 0;
			},
			end: function() {
				if (i !== data.length) throw new Error("extra data found");
			}
		};
	}
	function mapImage8Bit(image, pxData, getPxPos, bpp, data, rawPos) {
		let imageWidth = image.width;
		let imageHeight = image.height;
		let imagePass = image.index;
		for (let y = 0; y < imageHeight; y++) for (let x = 0; x < imageWidth; x++) {
			let pxPos = getPxPos(x, y, imagePass);
			pixelBppMapper[bpp](pxData, data, pxPos, rawPos);
			rawPos += bpp;
		}
		return rawPos;
	}
	function mapImageCustomBit(image, pxData, getPxPos, bpp, bits, maxBit) {
		let imageWidth = image.width;
		let imageHeight = image.height;
		let imagePass = image.index;
		for (let y = 0; y < imageHeight; y++) {
			for (let x = 0; x < imageWidth; x++) {
				let pixelData = bits.get(bpp);
				let pxPos = getPxPos(x, y, imagePass);
				pixelBppCustomMapper[bpp](pxData, pixelData, pxPos, maxBit);
			}
			bits.resetAfterLine();
		}
	}
	exports.dataToBitMap = function(data, bitmapInfo) {
		let width = bitmapInfo.width;
		let height = bitmapInfo.height;
		let depth = bitmapInfo.depth;
		let bpp = bitmapInfo.bpp;
		let interlace = bitmapInfo.interlace;
		let bits;
		if (depth !== 8) bits = bitRetriever(data, depth);
		let pxData;
		if (depth <= 8) pxData = Buffer.alloc(width * height * 4);
		else pxData = new Uint16Array(width * height * 4);
		let maxBit = Math.pow(2, depth) - 1;
		let rawPos = 0;
		let images;
		let getPxPos;
		if (interlace) {
			images = interlaceUtils.getImagePasses(width, height);
			getPxPos = interlaceUtils.getInterlaceIterator(width, height);
		} else {
			let nonInterlacedPxPos = 0;
			getPxPos = function() {
				let returner = nonInterlacedPxPos;
				nonInterlacedPxPos += 4;
				return returner;
			};
			images = [{
				width,
				height
			}];
		}
		for (let imageIndex = 0; imageIndex < images.length; imageIndex++) if (depth === 8) rawPos = mapImage8Bit(images[imageIndex], pxData, getPxPos, bpp, data, rawPos);
		else mapImageCustomBit(images[imageIndex], pxData, getPxPos, bpp, bits, maxBit);
		if (depth === 8) {
			if (rawPos !== data.length) throw new Error("extra data found");
		} else bits.end();
		return pxData;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/format-normaliser.js
var require_format_normaliser = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function dePalette(indata, outdata, width, height, palette) {
		let pxPos = 0;
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			let color = palette[indata[pxPos]];
			if (!color) throw new Error("index " + indata[pxPos] + " not in palette");
			for (let i = 0; i < 4; i++) outdata[pxPos + i] = color[i];
			pxPos += 4;
		}
	}
	function replaceTransparentColor(indata, outdata, width, height, transColor) {
		let pxPos = 0;
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			let makeTrans = false;
			if (transColor.length === 1) {
				if (transColor[0] === indata[pxPos]) makeTrans = true;
			} else if (transColor[0] === indata[pxPos] && transColor[1] === indata[pxPos + 1] && transColor[2] === indata[pxPos + 2]) makeTrans = true;
			if (makeTrans) for (let i = 0; i < 4; i++) outdata[pxPos + i] = 0;
			pxPos += 4;
		}
	}
	function scaleDepth(indata, outdata, width, height, depth) {
		let maxOutSample = 255;
		let maxInSample = Math.pow(2, depth) - 1;
		let pxPos = 0;
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			for (let i = 0; i < 4; i++) outdata[pxPos + i] = Math.floor(indata[pxPos + i] * maxOutSample / maxInSample + .5);
			pxPos += 4;
		}
	}
	module.exports = function(indata, imageData, skipRescale = false) {
		let depth = imageData.depth;
		let width = imageData.width;
		let height = imageData.height;
		let colorType = imageData.colorType;
		let transColor = imageData.transColor;
		let palette = imageData.palette;
		let outdata = indata;
		if (colorType === 3) dePalette(indata, outdata, width, height, palette);
		else {
			if (transColor) replaceTransparentColor(indata, outdata, width, height, transColor);
			if (depth !== 8 && !skipRescale) {
				if (depth === 16) outdata = Buffer.alloc(width * height * 4);
				scaleDepth(indata, outdata, width, height, depth);
			}
		}
		return outdata;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/parser-async.js
var require_parser_async = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let util$3 = __require("util");
	let zlib$4 = __require("zlib");
	let ChunkStream = require_chunkstream();
	let FilterAsync = require_filter_parse_async();
	let Parser = require_parser();
	let bitmapper = require_bitmapper();
	let formatNormaliser = require_format_normaliser();
	let ParserAsync = module.exports = function(options) {
		ChunkStream.call(this);
		this._parser = new Parser(options, {
			read: this.read.bind(this),
			error: this._handleError.bind(this),
			metadata: this._handleMetaData.bind(this),
			gamma: this.emit.bind(this, "gamma"),
			palette: this._handlePalette.bind(this),
			transColor: this._handleTransColor.bind(this),
			finished: this._finished.bind(this),
			inflateData: this._inflateData.bind(this),
			simpleTransparency: this._simpleTransparency.bind(this),
			headersFinished: this._headersFinished.bind(this)
		});
		this._options = options;
		this.writable = true;
		this._parser.start();
	};
	util$3.inherits(ParserAsync, ChunkStream);
	ParserAsync.prototype._handleError = function(err) {
		this.emit("error", err);
		this.writable = false;
		this.destroy();
		if (this._inflate && this._inflate.destroy) this._inflate.destroy();
		if (this._filter) {
			this._filter.destroy();
			this._filter.on("error", function() {});
		}
		this.errord = true;
	};
	ParserAsync.prototype._inflateData = function(data) {
		if (!this._inflate) {
			if (this._bitmapInfo.interlace) {
				this._inflate = zlib$4.createInflate();
				this._inflate.on("error", this.emit.bind(this, "error"));
				this._filter.on("complete", this._complete.bind(this));
				this._inflate.pipe(this._filter);
			} else {
				let imageSize = ((this._bitmapInfo.width * this._bitmapInfo.bpp * this._bitmapInfo.depth + 7 >> 3) + 1) * this._bitmapInfo.height;
				let chunkSize = Math.max(imageSize, zlib$4.Z_MIN_CHUNK);
				this._inflate = zlib$4.createInflate({ chunkSize });
				let leftToInflate = imageSize;
				let emitError = this.emit.bind(this, "error");
				this._inflate.on("error", function(err) {
					if (!leftToInflate) return;
					emitError(err);
				});
				this._filter.on("complete", this._complete.bind(this));
				let filterWrite = this._filter.write.bind(this._filter);
				this._inflate.on("data", function(chunk) {
					if (!leftToInflate) return;
					if (chunk.length > leftToInflate) chunk = chunk.slice(0, leftToInflate);
					leftToInflate -= chunk.length;
					filterWrite(chunk);
				});
				this._inflate.on("end", this._filter.end.bind(this._filter));
			}
		}
		this._inflate.write(data);
	};
	ParserAsync.prototype._handleMetaData = function(metaData) {
		this._metaData = metaData;
		this._bitmapInfo = Object.create(metaData);
		this._filter = new FilterAsync(this._bitmapInfo);
	};
	ParserAsync.prototype._handleTransColor = function(transColor) {
		this._bitmapInfo.transColor = transColor;
	};
	ParserAsync.prototype._handlePalette = function(palette) {
		this._bitmapInfo.palette = palette;
	};
	ParserAsync.prototype._simpleTransparency = function() {
		this._metaData.alpha = true;
	};
	ParserAsync.prototype._headersFinished = function() {
		this.emit("metadata", this._metaData);
	};
	ParserAsync.prototype._finished = function() {
		if (this.errord) return;
		if (!this._inflate) this.emit("error", "No Inflate block");
		else this._inflate.end();
	};
	ParserAsync.prototype._complete = function(filteredData) {
		if (this.errord) return;
		let normalisedBitmapData;
		try {
			let bitmapData = bitmapper.dataToBitMap(filteredData, this._bitmapInfo);
			normalisedBitmapData = formatNormaliser(bitmapData, this._bitmapInfo, this._options.skipRescale);
			bitmapData = null;
		} catch (ex) {
			this._handleError(ex);
			return;
		}
		this.emit("parsed", normalisedBitmapData);
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/bitpacker.js
var require_bitpacker = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let constants = require_constants();
	module.exports = function(dataIn, width, height, options) {
		let outHasAlpha = [constants.COLORTYPE_COLOR_ALPHA, constants.COLORTYPE_ALPHA].indexOf(options.colorType) !== -1;
		if (options.colorType === options.inputColorType) {
			let bigEndian = (function() {
				let buffer = /* @__PURE__ */ new ArrayBuffer(2);
				new DataView(buffer).setInt16(0, 256, true);
				return new Int16Array(buffer)[0] !== 256;
			})();
			if (options.bitDepth === 8 || options.bitDepth === 16 && bigEndian) return dataIn;
		}
		let data = options.bitDepth !== 16 ? dataIn : new Uint16Array(dataIn.buffer);
		let maxValue = 255;
		let inBpp = constants.COLORTYPE_TO_BPP_MAP[options.inputColorType];
		if (inBpp === 4 && !options.inputHasAlpha) inBpp = 3;
		let outBpp = constants.COLORTYPE_TO_BPP_MAP[options.colorType];
		if (options.bitDepth === 16) {
			maxValue = 65535;
			outBpp *= 2;
		}
		let outData = Buffer.alloc(width * height * outBpp);
		let inIndex = 0;
		let outIndex = 0;
		let bgColor = options.bgColor || {};
		if (bgColor.red === void 0) bgColor.red = maxValue;
		if (bgColor.green === void 0) bgColor.green = maxValue;
		if (bgColor.blue === void 0) bgColor.blue = maxValue;
		function getRGBA() {
			let red;
			let green;
			let blue;
			let alpha = maxValue;
			switch (options.inputColorType) {
				case constants.COLORTYPE_COLOR_ALPHA:
					alpha = data[inIndex + 3];
					red = data[inIndex];
					green = data[inIndex + 1];
					blue = data[inIndex + 2];
					break;
				case constants.COLORTYPE_COLOR:
					red = data[inIndex];
					green = data[inIndex + 1];
					blue = data[inIndex + 2];
					break;
				case constants.COLORTYPE_ALPHA:
					alpha = data[inIndex + 1];
					red = data[inIndex];
					green = red;
					blue = red;
					break;
				case constants.COLORTYPE_GRAYSCALE:
					red = data[inIndex];
					green = red;
					blue = red;
					break;
				default: throw new Error("input color type:" + options.inputColorType + " is not supported at present");
			}
			if (options.inputHasAlpha) {
				if (!outHasAlpha) {
					alpha /= maxValue;
					red = Math.min(Math.max(Math.round((1 - alpha) * bgColor.red + alpha * red), 0), maxValue);
					green = Math.min(Math.max(Math.round((1 - alpha) * bgColor.green + alpha * green), 0), maxValue);
					blue = Math.min(Math.max(Math.round((1 - alpha) * bgColor.blue + alpha * blue), 0), maxValue);
				}
			}
			return {
				red,
				green,
				blue,
				alpha
			};
		}
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			let rgba = getRGBA(data, inIndex);
			switch (options.colorType) {
				case constants.COLORTYPE_COLOR_ALPHA:
				case constants.COLORTYPE_COLOR:
					if (options.bitDepth === 8) {
						outData[outIndex] = rgba.red;
						outData[outIndex + 1] = rgba.green;
						outData[outIndex + 2] = rgba.blue;
						if (outHasAlpha) outData[outIndex + 3] = rgba.alpha;
					} else {
						outData.writeUInt16BE(rgba.red, outIndex);
						outData.writeUInt16BE(rgba.green, outIndex + 2);
						outData.writeUInt16BE(rgba.blue, outIndex + 4);
						if (outHasAlpha) outData.writeUInt16BE(rgba.alpha, outIndex + 6);
					}
					break;
				case constants.COLORTYPE_ALPHA:
				case constants.COLORTYPE_GRAYSCALE: {
					let grayscale = (rgba.red + rgba.green + rgba.blue) / 3;
					if (options.bitDepth === 8) {
						outData[outIndex] = grayscale;
						if (outHasAlpha) outData[outIndex + 1] = rgba.alpha;
					} else {
						outData.writeUInt16BE(grayscale, outIndex);
						if (outHasAlpha) outData.writeUInt16BE(rgba.alpha, outIndex + 2);
					}
					break;
				}
				default: throw new Error("unrecognised color Type " + options.colorType);
			}
			inIndex += inBpp;
			outIndex += outBpp;
		}
		return outData;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/filter-pack.js
var require_filter_pack = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let paethPredictor = require_paeth_predictor();
	function filterNone(pxData, pxPos, byteWidth, rawData, rawPos) {
		for (let x = 0; x < byteWidth; x++) rawData[rawPos + x] = pxData[pxPos + x];
	}
	function filterSumNone(pxData, pxPos, byteWidth) {
		let sum = 0;
		let length = pxPos + byteWidth;
		for (let i = pxPos; i < length; i++) sum += Math.abs(pxData[i]);
		return sum;
	}
	function filterSub(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
		for (let x = 0; x < byteWidth; x++) {
			let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
			let val = pxData[pxPos + x] - left;
			rawData[rawPos + x] = val;
		}
	}
	function filterSumSub(pxData, pxPos, byteWidth, bpp) {
		let sum = 0;
		for (let x = 0; x < byteWidth; x++) {
			let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
			let val = pxData[pxPos + x] - left;
			sum += Math.abs(val);
		}
		return sum;
	}
	function filterUp(pxData, pxPos, byteWidth, rawData, rawPos) {
		for (let x = 0; x < byteWidth; x++) {
			let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
			let val = pxData[pxPos + x] - up;
			rawData[rawPos + x] = val;
		}
	}
	function filterSumUp(pxData, pxPos, byteWidth) {
		let sum = 0;
		let length = pxPos + byteWidth;
		for (let x = pxPos; x < length; x++) {
			let up = pxPos > 0 ? pxData[x - byteWidth] : 0;
			let val = pxData[x] - up;
			sum += Math.abs(val);
		}
		return sum;
	}
	function filterAvg(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
		for (let x = 0; x < byteWidth; x++) {
			let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
			let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
			let val = pxData[pxPos + x] - (left + up >> 1);
			rawData[rawPos + x] = val;
		}
	}
	function filterSumAvg(pxData, pxPos, byteWidth, bpp) {
		let sum = 0;
		for (let x = 0; x < byteWidth; x++) {
			let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
			let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
			let val = pxData[pxPos + x] - (left + up >> 1);
			sum += Math.abs(val);
		}
		return sum;
	}
	function filterPaeth(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
		for (let x = 0; x < byteWidth; x++) {
			let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
			let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
			let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
			let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
			rawData[rawPos + x] = val;
		}
	}
	function filterSumPaeth(pxData, pxPos, byteWidth, bpp) {
		let sum = 0;
		for (let x = 0; x < byteWidth; x++) {
			let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
			let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
			let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
			let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
			sum += Math.abs(val);
		}
		return sum;
	}
	let filters = {
		0: filterNone,
		1: filterSub,
		2: filterUp,
		3: filterAvg,
		4: filterPaeth
	};
	let filterSums = {
		0: filterSumNone,
		1: filterSumSub,
		2: filterSumUp,
		3: filterSumAvg,
		4: filterSumPaeth
	};
	module.exports = function(pxData, width, height, options, bpp) {
		let filterTypes;
		if (!("filterType" in options) || options.filterType === -1) filterTypes = [
			0,
			1,
			2,
			3,
			4
		];
		else if (typeof options.filterType === "number") filterTypes = [options.filterType];
		else throw new Error("unrecognised filter types");
		if (options.bitDepth === 16) bpp *= 2;
		let byteWidth = width * bpp;
		let rawPos = 0;
		let pxPos = 0;
		let rawData = Buffer.alloc((byteWidth + 1) * height);
		let sel = filterTypes[0];
		for (let y = 0; y < height; y++) {
			if (filterTypes.length > 1) {
				let min = Infinity;
				for (let i = 0; i < filterTypes.length; i++) {
					let sum = filterSums[filterTypes[i]](pxData, pxPos, byteWidth, bpp);
					if (sum < min) {
						sel = filterTypes[i];
						min = sum;
					}
				}
			}
			rawData[rawPos] = sel;
			rawPos++;
			filters[sel](pxData, pxPos, byteWidth, rawData, rawPos, bpp);
			rawPos += byteWidth;
			pxPos += byteWidth;
		}
		return rawData;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/packer.js
var require_packer = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let constants = require_constants();
	let CrcStream = require_crc();
	let bitPacker = require_bitpacker();
	let filter = require_filter_pack();
	let zlib$3 = __require("zlib");
	let Packer = module.exports = function(options) {
		this._options = options;
		options.deflateChunkSize = options.deflateChunkSize || 32768;
		options.deflateLevel = options.deflateLevel != null ? options.deflateLevel : 9;
		options.deflateStrategy = options.deflateStrategy != null ? options.deflateStrategy : 3;
		options.inputHasAlpha = options.inputHasAlpha != null ? options.inputHasAlpha : true;
		options.deflateFactory = options.deflateFactory || zlib$3.createDeflate;
		options.bitDepth = options.bitDepth || 8;
		options.colorType = typeof options.colorType === "number" ? options.colorType : constants.COLORTYPE_COLOR_ALPHA;
		options.inputColorType = typeof options.inputColorType === "number" ? options.inputColorType : constants.COLORTYPE_COLOR_ALPHA;
		if ([
			constants.COLORTYPE_GRAYSCALE,
			constants.COLORTYPE_COLOR,
			constants.COLORTYPE_COLOR_ALPHA,
			constants.COLORTYPE_ALPHA
		].indexOf(options.colorType) === -1) throw new Error("option color type:" + options.colorType + " is not supported at present");
		if ([
			constants.COLORTYPE_GRAYSCALE,
			constants.COLORTYPE_COLOR,
			constants.COLORTYPE_COLOR_ALPHA,
			constants.COLORTYPE_ALPHA
		].indexOf(options.inputColorType) === -1) throw new Error("option input color type:" + options.inputColorType + " is not supported at present");
		if (options.bitDepth !== 8 && options.bitDepth !== 16) throw new Error("option bit depth:" + options.bitDepth + " is not supported at present");
	};
	Packer.prototype.getDeflateOptions = function() {
		return {
			chunkSize: this._options.deflateChunkSize,
			level: this._options.deflateLevel,
			strategy: this._options.deflateStrategy
		};
	};
	Packer.prototype.createDeflate = function() {
		return this._options.deflateFactory(this.getDeflateOptions());
	};
	Packer.prototype.filterData = function(data, width, height) {
		let packedData = bitPacker(data, width, height, this._options);
		let bpp = constants.COLORTYPE_TO_BPP_MAP[this._options.colorType];
		return filter(packedData, width, height, this._options, bpp);
	};
	Packer.prototype._packChunk = function(type, data) {
		let len = data ? data.length : 0;
		let buf = Buffer.alloc(len + 12);
		buf.writeUInt32BE(len, 0);
		buf.writeUInt32BE(type, 4);
		if (data) data.copy(buf, 8);
		buf.writeInt32BE(CrcStream.crc32(buf.slice(4, buf.length - 4)), buf.length - 4);
		return buf;
	};
	Packer.prototype.packGAMA = function(gamma) {
		let buf = Buffer.alloc(4);
		buf.writeUInt32BE(Math.floor(gamma * constants.GAMMA_DIVISION), 0);
		return this._packChunk(constants.TYPE_gAMA, buf);
	};
	Packer.prototype.packIHDR = function(width, height) {
		let buf = Buffer.alloc(13);
		buf.writeUInt32BE(width, 0);
		buf.writeUInt32BE(height, 4);
		buf[8] = this._options.bitDepth;
		buf[9] = this._options.colorType;
		buf[10] = 0;
		buf[11] = 0;
		buf[12] = 0;
		return this._packChunk(constants.TYPE_IHDR, buf);
	};
	Packer.prototype.packIDAT = function(data) {
		return this._packChunk(constants.TYPE_IDAT, data);
	};
	Packer.prototype.packIEND = function() {
		return this._packChunk(constants.TYPE_IEND, null);
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/packer-async.js
var require_packer_async = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let util$2 = __require("util");
	let Stream$1 = __require("stream");
	let constants = require_constants();
	let Packer = require_packer();
	let PackerAsync = module.exports = function(opt) {
		Stream$1.call(this);
		let options = opt || {};
		this._packer = new Packer(options);
		this._deflate = this._packer.createDeflate();
		this.readable = true;
	};
	util$2.inherits(PackerAsync, Stream$1);
	PackerAsync.prototype.pack = function(data, width, height, gamma) {
		this.emit("data", Buffer.from(constants.PNG_SIGNATURE));
		this.emit("data", this._packer.packIHDR(width, height));
		if (gamma) this.emit("data", this._packer.packGAMA(gamma));
		let filteredData = this._packer.filterData(data, width, height);
		this._deflate.on("error", this.emit.bind(this, "error"));
		this._deflate.on("data", function(compressedData) {
			this.emit("data", this._packer.packIDAT(compressedData));
		}.bind(this));
		this._deflate.on("end", function() {
			this.emit("data", this._packer.packIEND());
			this.emit("end");
		}.bind(this));
		this._deflate.end(filteredData);
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/sync-inflate.js
var require_sync_inflate = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let assert = __require("assert").ok;
	let zlib$2 = __require("zlib");
	let util$1 = __require("util");
	let kMaxLength = __require("buffer").kMaxLength;
	function Inflate(opts) {
		if (!(this instanceof Inflate)) return new Inflate(opts);
		if (opts && opts.chunkSize < zlib$2.Z_MIN_CHUNK) opts.chunkSize = zlib$2.Z_MIN_CHUNK;
		zlib$2.Inflate.call(this, opts);
		this._offset = this._offset === void 0 ? this._outOffset : this._offset;
		this._buffer = this._buffer || this._outBuffer;
		if (opts && opts.maxLength != null) this._maxLength = opts.maxLength;
	}
	function createInflate(opts) {
		return new Inflate(opts);
	}
	function _close(engine, callback) {
		if (callback) process.nextTick(callback);
		if (!engine._handle) return;
		engine._handle.close();
		engine._handle = null;
	}
	Inflate.prototype._processChunk = function(chunk, flushFlag, asyncCb) {
		if (typeof asyncCb === "function") return zlib$2.Inflate._processChunk.call(this, chunk, flushFlag, asyncCb);
		let self = this;
		let availInBefore = chunk && chunk.length;
		let availOutBefore = this._chunkSize - this._offset;
		let leftToInflate = this._maxLength;
		let inOff = 0;
		let buffers = [];
		let nread = 0;
		let error;
		this.on("error", function(err) {
			error = err;
		});
		function handleChunk(availInAfter, availOutAfter) {
			if (self._hadError) return;
			let have = availOutBefore - availOutAfter;
			assert(have >= 0, "have should not go down");
			if (have > 0) {
				let out = self._buffer.slice(self._offset, self._offset + have);
				self._offset += have;
				if (out.length > leftToInflate) out = out.slice(0, leftToInflate);
				buffers.push(out);
				nread += out.length;
				leftToInflate -= out.length;
				if (leftToInflate === 0) return false;
			}
			if (availOutAfter === 0 || self._offset >= self._chunkSize) {
				availOutBefore = self._chunkSize;
				self._offset = 0;
				self._buffer = Buffer.allocUnsafe(self._chunkSize);
			}
			if (availOutAfter === 0) {
				inOff += availInBefore - availInAfter;
				availInBefore = availInAfter;
				return true;
			}
			return false;
		}
		assert(this._handle, "zlib binding closed");
		let res;
		do {
			res = this._handle.writeSync(flushFlag, chunk, inOff, availInBefore, this._buffer, this._offset, availOutBefore);
			res = res || this._writeState;
		} while (!this._hadError && handleChunk(res[0], res[1]));
		if (this._hadError) throw error;
		if (nread >= kMaxLength) {
			_close(this);
			throw new RangeError("Cannot create final Buffer. It would be larger than 0x" + kMaxLength.toString(16) + " bytes");
		}
		let buf = Buffer.concat(buffers, nread);
		_close(this);
		return buf;
	};
	util$1.inherits(Inflate, zlib$2.Inflate);
	function zlibBufferSync(engine, buffer) {
		if (typeof buffer === "string") buffer = Buffer.from(buffer);
		if (!(buffer instanceof Buffer)) throw new TypeError("Not a string or buffer");
		let flushFlag = engine._finishFlushFlag;
		if (flushFlag == null) flushFlag = zlib$2.Z_FINISH;
		return engine._processChunk(buffer, flushFlag);
	}
	function inflateSync(buffer, opts) {
		return zlibBufferSync(new Inflate(opts), buffer);
	}
	module.exports = exports = inflateSync;
	exports.Inflate = Inflate;
	exports.createInflate = createInflate;
	exports.inflateSync = inflateSync;
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/sync-reader.js
var require_sync_reader = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let SyncReader = module.exports = function(buffer) {
		this._buffer = buffer;
		this._reads = [];
	};
	SyncReader.prototype.read = function(length, callback) {
		this._reads.push({
			length: Math.abs(length),
			allowLess: length < 0,
			func: callback
		});
	};
	SyncReader.prototype.process = function() {
		while (this._reads.length > 0 && this._buffer.length) {
			let read = this._reads[0];
			if (this._buffer.length && (this._buffer.length >= read.length || read.allowLess)) {
				this._reads.shift();
				let buf = this._buffer;
				this._buffer = buf.slice(read.length);
				read.func.call(this, buf.slice(0, read.length));
			} else break;
		}
		if (this._reads.length > 0) throw new Error("There are some read requests waitng on finished stream");
		if (this._buffer.length > 0) throw new Error("unrecognised content at end of stream");
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/filter-parse-sync.js
var require_filter_parse_sync = /* @__PURE__ */ __commonJSMin(((exports) => {
	let SyncReader = require_sync_reader();
	let Filter = require_filter_parse();
	exports.process = function(inBuffer, bitmapInfo) {
		let outBuffers = [];
		let reader = new SyncReader(inBuffer);
		new Filter(bitmapInfo, {
			read: reader.read.bind(reader),
			write: function(bufferPart) {
				outBuffers.push(bufferPart);
			},
			complete: function() {}
		}).start();
		reader.process();
		return Buffer.concat(outBuffers);
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/parser-sync.js
var require_parser_sync = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let hasSyncZlib = true;
	let zlib$1 = __require("zlib");
	let inflateSync = require_sync_inflate();
	if (!zlib$1.deflateSync) hasSyncZlib = false;
	let SyncReader = require_sync_reader();
	let FilterSync = require_filter_parse_sync();
	let Parser = require_parser();
	let bitmapper = require_bitmapper();
	let formatNormaliser = require_format_normaliser();
	module.exports = function(buffer, options) {
		if (!hasSyncZlib) throw new Error("To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0");
		let err;
		function handleError(_err_) {
			err = _err_;
		}
		let metaData;
		function handleMetaData(_metaData_) {
			metaData = _metaData_;
		}
		function handleTransColor(transColor) {
			metaData.transColor = transColor;
		}
		function handlePalette(palette) {
			metaData.palette = palette;
		}
		function handleSimpleTransparency() {
			metaData.alpha = true;
		}
		let gamma;
		function handleGamma(_gamma_) {
			gamma = _gamma_;
		}
		let inflateDataList = [];
		function handleInflateData(inflatedData) {
			inflateDataList.push(inflatedData);
		}
		let reader = new SyncReader(buffer);
		new Parser(options, {
			read: reader.read.bind(reader),
			error: handleError,
			metadata: handleMetaData,
			gamma: handleGamma,
			palette: handlePalette,
			transColor: handleTransColor,
			inflateData: handleInflateData,
			simpleTransparency: handleSimpleTransparency
		}).start();
		reader.process();
		if (err) throw err;
		let inflateData = Buffer.concat(inflateDataList);
		inflateDataList.length = 0;
		let inflatedData;
		if (metaData.interlace) inflatedData = zlib$1.inflateSync(inflateData);
		else {
			let imageSize = ((metaData.width * metaData.bpp * metaData.depth + 7 >> 3) + 1) * metaData.height;
			inflatedData = inflateSync(inflateData, {
				chunkSize: imageSize,
				maxLength: imageSize
			});
		}
		inflateData = null;
		if (!inflatedData || !inflatedData.length) throw new Error("bad png - invalid inflate data response");
		let unfilteredData = FilterSync.process(inflatedData, metaData);
		inflateData = null;
		let bitmapData = bitmapper.dataToBitMap(unfilteredData, metaData);
		unfilteredData = null;
		let normalisedBitmapData = formatNormaliser(bitmapData, metaData, options.skipRescale);
		metaData.data = normalisedBitmapData;
		metaData.gamma = gamma || 0;
		return metaData;
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/packer-sync.js
var require_packer_sync = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	let hasSyncZlib = true;
	let zlib = __require("zlib");
	if (!zlib.deflateSync) hasSyncZlib = false;
	let constants = require_constants();
	let Packer = require_packer();
	module.exports = function(metaData, opt) {
		if (!hasSyncZlib) throw new Error("To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0");
		let packer = new Packer(opt || {});
		let chunks = [];
		chunks.push(Buffer.from(constants.PNG_SIGNATURE));
		chunks.push(packer.packIHDR(metaData.width, metaData.height));
		if (metaData.gamma) chunks.push(packer.packGAMA(metaData.gamma));
		let filteredData = packer.filterData(metaData.data, metaData.width, metaData.height);
		let compressedData = zlib.deflateSync(filteredData, packer.getDeflateOptions());
		filteredData = null;
		if (!compressedData || !compressedData.length) throw new Error("bad png - invalid compressed data response");
		chunks.push(packer.packIDAT(compressedData));
		chunks.push(packer.packIEND());
		return Buffer.concat(chunks);
	};
}));
//#endregion
//#region node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/png-sync.js
var require_png_sync = /* @__PURE__ */ __commonJSMin(((exports) => {
	let parse = require_parser_sync();
	let pack = require_packer_sync();
	exports.read = function(buffer, options) {
		return parse(buffer, options || {});
	};
	exports.write = function(png, options) {
		return pack(png, options);
	};
}));
//#endregion
//#region src/render-compare.ts
var import_png = (/* @__PURE__ */ __commonJSMin(((exports) => {
	let util = __require("util");
	let Stream = __require("stream");
	let Parser = require_parser_async();
	let Packer = require_packer_async();
	let PNGSync = require_png_sync();
	let PNG = exports.PNG = function(options) {
		Stream.call(this);
		options = options || {};
		this.width = options.width | 0;
		this.height = options.height | 0;
		this.data = this.width > 0 && this.height > 0 ? Buffer.alloc(4 * this.width * this.height) : null;
		if (options.fill && this.data) this.data.fill(0);
		this.gamma = 0;
		this.readable = this.writable = true;
		this._parser = new Parser(options);
		this._parser.on("error", this.emit.bind(this, "error"));
		this._parser.on("close", this._handleClose.bind(this));
		this._parser.on("metadata", this._metadata.bind(this));
		this._parser.on("gamma", this._gamma.bind(this));
		this._parser.on("parsed", function(data) {
			this.data = data;
			this.emit("parsed", data);
		}.bind(this));
		this._packer = new Packer(options);
		this._packer.on("data", this.emit.bind(this, "data"));
		this._packer.on("end", this.emit.bind(this, "end"));
		this._parser.on("close", this._handleClose.bind(this));
		this._packer.on("error", this.emit.bind(this, "error"));
	};
	util.inherits(PNG, Stream);
	PNG.sync = PNGSync;
	PNG.prototype.pack = function() {
		if (!this.data || !this.data.length) {
			this.emit("error", "No data provided");
			return this;
		}
		process.nextTick(function() {
			this._packer.pack(this.data, this.width, this.height, this.gamma);
		}.bind(this));
		return this;
	};
	PNG.prototype.parse = function(data, callback) {
		if (callback) {
			let onParsed, onError;
			onParsed = function(parsedData) {
				this.removeListener("error", onError);
				this.data = parsedData;
				callback(null, this);
			}.bind(this);
			onError = function(err) {
				this.removeListener("parsed", onParsed);
				callback(err, null);
			}.bind(this);
			this.once("parsed", onParsed);
			this.once("error", onError);
		}
		this.end(data);
		return this;
	};
	PNG.prototype.write = function(data) {
		this._parser.write(data);
		return true;
	};
	PNG.prototype.end = function(data) {
		this._parser.end(data);
	};
	PNG.prototype._metadata = function(metadata) {
		this.width = metadata.width;
		this.height = metadata.height;
		this.emit("metadata", metadata);
	};
	PNG.prototype._gamma = function(gamma) {
		this.gamma = gamma;
	};
	PNG.prototype._handleClose = function() {
		if (!this._parser.writable && !this._packer.readable) this.emit("close");
	};
	PNG.bitblt = function(src, dst, srcX, srcY, width, height, deltaX, deltaY) {
		srcX |= 0;
		srcY |= 0;
		width |= 0;
		height |= 0;
		deltaX |= 0;
		deltaY |= 0;
		if (srcX > src.width || srcY > src.height || srcX + width > src.width || srcY + height > src.height) throw new Error("bitblt reading outside image");
		if (deltaX > dst.width || deltaY > dst.height || deltaX + width > dst.width || deltaY + height > dst.height) throw new Error("bitblt writing outside image");
		for (let y = 0; y < height; y++) src.data.copy(dst.data, (deltaY + y) * dst.width + deltaX << 2, (srcY + y) * src.width + srcX << 2, (srcY + y) * src.width + srcX + width << 2);
	};
	PNG.prototype.bitblt = function(dst, srcX, srcY, width, height, deltaX, deltaY) {
		PNG.bitblt(this, dst, srcX, srcY, width, height, deltaX, deltaY);
		return this;
	};
	PNG.adjustGamma = function(src) {
		if (src.gamma) {
			for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
				let idx = src.width * y + x << 2;
				for (let i = 0; i < 3; i++) {
					let sample = src.data[idx + i] / 255;
					sample = Math.pow(sample, 1 / 2.2 / src.gamma);
					src.data[idx + i] = Math.round(sample * 255);
				}
			}
			src.gamma = 0;
		}
	};
	PNG.prototype.adjustGamma = function() {
		PNG.adjustGamma(this);
	};
})))();
const MAX_PIXELS = 12e6;
const MAX_RENDER_BYTES = 12582912;
const PNG_SIGNATURE = Buffer$1.from([
	137,
	80,
	78,
	71,
	13,
	10,
	26,
	10
]);
const PREVIEW_MAX_SIDE = 384;
const PREVIEW_PADDING = 16;
const PREVIEW_GUTTER = 8;
const newBounds = () => ({
	left: Infinity,
	top: Infinity,
	right: -1,
	bottom: -1
});
function addPoint(b, x, y) {
	if (x < b.left) b.left = x;
	if (y < b.top) b.top = y;
	if (x > b.right) b.right = x;
	if (y > b.bottom) b.bottom = y;
}
const box = (b) => b.right < 0 ? null : {
	x: b.left,
	y: b.top,
	width: b.right - b.left + 1,
	height: b.bottom - b.top + 1
};
const percent = (n, d) => Math.round(n * 1e5 / d) / 1e3;
function decodePng(data) {
	const bytes = Buffer$1.from(data.buffer, data.byteOffset, data.byteLength);
	if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("请选择有效的 PNG 渲染图。");
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	if (bytes.length > 12582912 || width === 0 || height === 0 || width * height > MAX_PIXELS) throw new Error("PNG 超出 12 MiB 或 1200 万像素；请先裁切渲染区域。");
	if (bytes[28] !== 0) throw new Error("请把交错 PNG 导出为普通 PNG 后再比对。");
	try {
		return import_png.PNG.sync.read(bytes, { checkCRC: true });
	} catch {
		throw new Error("PNG 解码失败；请检查文件是否完整。");
	}
}
function makePreview(before, after, change) {
	const x = Math.max(0, change.x - PREVIEW_PADDING);
	const y = Math.max(0, change.y - PREVIEW_PADDING);
	const cropWidth = Math.min(after.width, change.x + change.width + PREVIEW_PADDING) - x;
	const cropHeight = Math.min(after.height, change.y + change.height + PREVIEW_PADDING) - y;
	const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(cropWidth, cropHeight));
	const panelWidth = Math.max(1, Math.round(cropWidth * scale));
	const panelHeight = Math.max(1, Math.round(cropHeight * scale));
	const png = new import_png.PNG({
		width: panelWidth * 2 + PREVIEW_GUTTER,
		height: panelHeight
	});
	for (let dy = 0; dy < panelHeight; dy++) for (let dx = 0; dx < png.width; dx++) {
		const out = (dy * png.width + dx) * 4;
		if (dx >= panelWidth && dx < panelWidth + PREVIEW_GUTTER) {
			png.data.set([
				96,
				96,
				96,
				255
			], out);
			continue;
		}
		const left = dx < panelWidth;
		const column = left ? dx : dx - panelWidth - PREVIEW_GUTTER;
		const sx = x + Math.floor((column + .5) * cropWidth / panelWidth);
		const src = ((y + Math.floor((dy + .5) * cropHeight / panelHeight)) * after.width + sx) * 4;
		png.data.set((left ? before : after).data.subarray(src, src + 4), out);
	}
	return {
		bytes: import_png.PNG.sync.write(png),
		crop: {
			x,
			y,
			width: cropWidth,
			height: cropHeight
		},
		width: png.width,
		height: png.height
	};
}
function prepareRenderComparison(current, reference, threshold = 8, wantPreview = false) {
	if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255) throw new Error("差异阈值需为 0–255 的整数。");
	const image = decodePng(current);
	const before = reference === void 0 ? void 0 : decodePng(reference);
	const { width, height, data } = image;
	const count = width * height;
	const comparable = before !== void 0 && before.width === width && before.height === height;
	const visibleBounds = newBounds(), priorBounds = newBounds(), differenceBounds = newBounds();
	let visible = 0, previousVisible = 0, changed = 0, newlyVisible = 0, newlyTransparent = 0;
	const quadrants = [
		0,
		0,
		0,
		0
	];
	const prior = comparable ? before.data : void 0;
	for (let i = 0; i < count; i++) {
		const off = i * 4, x = i % width, y = Math.floor(i / width);
		const a = data[off + 3];
		if (a > 0) {
			visible++;
			addPoint(visibleBounds, x, y);
		}
		if (!prior) continue;
		const b = prior[off + 3];
		if (b > 0) {
			previousVisible++;
			addPoint(priorBounds, x, y);
		}
		if (a > 0 && b === 0) newlyVisible++;
		if (b > 0 && a === 0) newlyTransparent++;
		if (Math.abs(a - b) > threshold || Math.abs(data[off] * a - prior[off] * b) > threshold * 255 || Math.abs(data[off + 1] * a - prior[off + 1] * b) > threshold * 255 || Math.abs(data[off + 2] * a - prior[off + 2] * b) > threshold * 255) {
			changed++;
			addPoint(differenceBounds, x, y);
			const quadrant = (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
			quadrants[quadrant] = quadrants[quadrant] + 1;
		}
	}
	const changedBounds = box(differenceBounds);
	return {
		report: {
			current: {
				width,
				height,
				visiblePixels: visible,
				visiblePercent: percent(visible, count),
				visibleBounds: box(visibleBounds)
			},
			reference: before === void 0 ? null : {
				width: before.width,
				height: before.height
			},
			comparison: !comparable ? null : {
				threshold,
				changedPixels: changed,
				changedPercent: percent(changed, count),
				changedBounds,
				referenceVisiblePixels: previousVisible,
				referenceVisibleBounds: box(priorBounds),
				newlyVisible,
				newlyTransparent,
				changedQuadrants: {
					topLeft: quadrants[0],
					topRight: quadrants[1],
					bottomLeft: quadrants[2],
					bottomRight: quadrants[3]
				}
			},
			note: before !== void 0 && !comparable ? "两张图尺寸不同，未比较像素；请用同一画布尺寸重新渲染。" : void 0
		},
		preview: wantPreview && comparable && changedBounds !== null ? makePreview(before, image, changedBounds) : void 0
	};
}
//#endregion
//#region src/render-compare-tool.ts
/** Only publish a generated name in the writable session's local workspace. */
async function savePreview(ctx, exec, bytes) {
	const session = exec.agent?.session;
	const policy = session?.header.cwd === void 0 ? void 0 : ctx.get("sandboxPolicy")?.resolve({ session });
	if (policy === void 0 || policy.mode !== "workspace-write" && policy.mode !== "danger-full-access") throw new Error("当前会话没有可写工作区；未生成对照图。");
	if (!isAbsolute(policy.workspaceRoot)) throw new Error("只支持保存到本机工作区。");
	const target = await ctx.fs.resolve(policy.workspaceRoot, { signal: exec.signal });
	const processPath = ctx.fs.processPath(target);
	const mapped = ctx.fs.processPathFromHostPath(processPath);
	if (!isAbsolute(processPath) || mapped === void 0 || relative(processPath, mapped) !== "") throw new Error("只支持保存到本机工作区。");
	const root = await realpath(processPath);
	if (relative(root, processPath) !== "") throw new Error("工作区路径已变更；请重新比对。");
	const output = join(root, `render-compare-${randomUUID()}.png`);
	const staging = `${output}.tmp`;
	exec.signal.throwIfAborted();
	const file = await open(staging, "wx", 384);
	try {
		try {
			await file.writeFile(bytes, { signal: exec.signal });
		} finally {
			await file.close();
		}
		exec.signal.throwIfAborted();
		await link(staging, output);
		return output;
	} finally {
		await unlink(staging).catch(() => void 0);
	}
}
function createRenderCompareTool(ctx, enabled) {
	const readPng = async (path, exec) => {
		if (!path.trim()) throw new Error("请提供 PNG 文件路径。");
		const cwd = exec.agent === void 0 ? void 0 : await ctx.workingDirectory.ensure(exec.agent, exec.signal);
		const target = await ctx.fs.resolve(path, {
			...cwd === void 0 ? {} : { cwd },
			signal: exec.signal
		});
		if ((await ctx.fs.stat(target, exec.signal))?.type !== "file") throw new Error("不是可读的普通文件。");
		return ctx.fs.readBytes(target, exec.signal, MAX_RENDER_BYTES);
	};
	return defineTool({
		name: "compare_render_png",
		description: "在本地检查 PNG 渲染结果，默认只返回文字数据。需要目视确认时设置 preview=true，保存一张变化区对照图，只返回路径，不把图片传给模型。迭代渲染时，需要检查空白、图层是否改变、变化区域或透明边界时，优先用此工具代替反复 read_image。需要判断画风或物体含义时仍用 read_image。",
		parameters: {
			image_path: {
				type: "string",
				required: true,
				description: "当前 PNG 的工作区路径。"
			},
			reference_path: {
				type: "string",
				description: "可选的同尺寸参考 PNG；省略则只检查当前图的尺寸和透明边界。"
			},
			preview: {
				type: "boolean",
				description: "是否将有变化的区域保存为一张 PNG（左旧右新）。默认不写文件；不传给模型。"
			},
			threshold: {
				type: "integer",
				description: "每通道差异阈值(0–255)，默认 8；0 为严格比较。"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { report: {
					type: "string",
					required: true
				} }
			},
			render: (_args, value) => [{
				type: "text",
				text: value.report
			}]
		},
		timeoutMs: 15e3,
		async execute(args, exec) {
			if (!enabled()) throw new Error("渲染图文字对比未启用。");
			const current = await readPng(args.image_path, exec);
			const reference = args.reference_path === void 0 ? void 0 : await readPng(args.reference_path, exec);
			exec.signal.throwIfAborted();
			const { report, preview } = prepareRenderComparison(current, reference, args.threshold, args.preview === true);
			if (args.preview !== true) return { report: JSON.stringify(report) };
			if (preview === void 0) return { report: JSON.stringify({
				...report,
				preview: null,
				previewNote: "无可比对的变化区，未生成对照图。"
			}) };
			try {
				const path = await savePreview(ctx, exec, preview.bytes);
				return { report: JSON.stringify({
					...report,
					preview: {
						path,
						crop: preview.crop,
						width: preview.width,
						height: preview.height,
						order: "左旧右新"
					}
				}) };
			} catch (error) {
				exec.signal.throwIfAborted();
				const previewNote = error instanceof Error && error.message.endsWith("。") ? error.message : "无法将对照图写入工作区。";
				return { report: JSON.stringify({
					...report,
					preview: null,
					previewNote
				}) };
			}
		},
		presentCall(args) {
			return {
				card: "generic",
				title: "渲染图文字对比",
				kind: args.preview === true ? "edit" : "read"
			};
		}
	});
}
function installRenderCompareTool(ctx, scope) {
	const fiber = ctx.inject([
		"tools",
		"fs",
		"workingDirectory"
	], (toolCtx) => {
		toolCtx.effect(() => {
			const enabled = () => scope.get().uiOptimize === true && scope.get().optRenderCompare === true;
			const definition = createRenderCompareTool(toolCtx, enabled);
			let off;
			const sync = () => {
				if (enabled()) off ??= toolCtx.tools.register(definition);
				else if (off) {
					off();
					off = void 0;
				}
			};
			const unwatch = scope.watch(sync);
			sync();
			return () => {
				unwatch();
				off?.();
			};
		}, "ypuddin-dsh-tools: render comparison");
	});
	return () => {
		fiber.dispose?.();
	};
}
//#endregion
//#region src/workspace-guidance.ts
const WORKSPACE_GUIDANCE = `Use the session's workspace root, not the shell's current directory, as
the boundary for changes. Prefer project-relative paths. Keep all creates
(including mkdir), writes, edits, moves, deletes, and generated files inside
the workspace, including changes made by Shell, scripts, or delegated agents.
Check resolved paths and both ends of a move; absolute paths, parent paths,
and symlinks or junctions must not silently lead outside. Full Access changes
tool permissions, not task scope. Only make an outside change when the user
explicitly requests or approves that location and action. If the root is
unknown, resolve it before writing; if an outside write is necessary but
not approved, ask first or choose an in-workspace alternative.

For render regression checks, prefer compare_render_png when available
and start with its text metrics. Do not send render images or crops to
a model unless the user asks for visual inspection.`;
/** Standard has no plugin-owned persona to edit; add one scoped guidance section. */
function installWorkspaceGuidance(ctx, scope) {
	const fiber = ctx.inject(["systemPrompt", "agentPresets"], (child) => {
		child.effect(() => {
			let remove;
			const sync = () => {
				if (scope.get().uiOptimize === true && scope.get().optWorkspaceGuidance !== false) remove ??= child.systemPrompt.section({
					name: "ypuddin:workspace-guidance",
					order: child.systemPrompt.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX") + 1,
					text: ({ agent }) => {
						if (!agent) return "";
						return (child.agentPresets.presetForSession(agent.session) ?? agent.session.header.agentPreset) === "standard" ? WORKSPACE_GUIDANCE : "";
					}
				});
				else if (remove) {
					remove();
					remove = void 0;
				}
			};
			const unwatch = scope.watch(sync);
			sync();
			return () => {
				unwatch();
				remove?.();
			};
		}, "ypuddin-dsh-tools: workspace guidance");
	});
	return () => {
		fiber.dispose?.();
	};
}
//#endregion
//#region src/model-probe.ts
/** Web route the slider reads the full effort ladder from / borrows a slot through. */
const EFFORT_LADDER_ROUTE_PATH = "/ypuddin/effort-ladder";
const NS_PIAI = settingsNamespace("llm-pi-ai");
const FETCH_TIMEOUT_MS = 4e3;
/** DSH(pi-ai)认可的档位键;llm-deck 的 effort 字符串用同一套拼写。 */
const DSH_LEVELS = /* @__PURE__ */ new Set([
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
]);
/**
* 每种协议**允许**的 compat 字段(DSH catalog 的 COMPAT_GATES)。写一个该协议不收的
* 字段,整条 settings 写入会被校验拒掉并回滚——探得的档位也一起丢了。探测器按端点
* 形状给出的 compat 是"completions 口味"的,落盘前按目标协议过滤。
*/
const COMPAT_BY_API = {
	"openai-completions": /* @__PURE__ */ new Set([
		"supportsStore",
		"supportsDeveloperRole",
		"supportsReasoningEffort",
		"supportsUsageInStreaming",
		"supportsFinishReason",
		"maxTokensField",
		"requiresToolResultName",
		"requiresAssistantAfterToolResult",
		"thinkingFormat",
		"chatTemplateKwargs",
		"chatTemplateArgs"
	]),
	"openai-responses": /* @__PURE__ */ new Set([
		"supportsDeveloperRole",
		"supportsMaxOutputTokens",
		"supportsStrictMode",
		"supportsLongCacheRetention"
	]),
	"azure-openai-responses": /* @__PURE__ */ new Set([
		"supportsDeveloperRole",
		"supportsMaxOutputTokens",
		"supportsStrictMode",
		"supportsLongCacheRetention"
	]),
	"openai-codex-responses": /* @__PURE__ */ new Set([
		"supportsDeveloperRole",
		"supportsMaxOutputTokens",
		"supportsStrictMode",
		"supportsLongCacheRetention"
	]),
	"anthropic-messages": /* @__PURE__ */ new Set([
		"supportsEagerToolInputStreaming",
		"supportsLongCacheRetention",
		"supportsCacheControlOnTools",
		"supportsTemperature",
		"forceAdaptiveThinking",
		"allowEmptySignature",
		"supportsStrictTools"
	]),
	"bedrock-converse-stream": /* @__PURE__ */ new Set(["supportsStrictMode"])
};
/** 只保留目标协议支持的 compat 字段，未知协议不写推断的兼容字段。 */
function compatFor(api, compat) {
	const allowed = COMPAT_BY_API[api ?? "openai-completions"];
	if (allowed === void 0) return {};
	return Object.fromEntries(Object.entries(compat).filter(([field]) => allowed.has(field)));
}
async function fetchJson(url, apiKey, cache) {
	const cacheKey = `${url}|${apiKey ?? ""}`;
	const cached = cache?.get(cacheKey);
	if (cached !== void 0) return cached;
	const pending = (async () => {
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
		}, FETCH_TIMEOUT_MS);
		try {
			const res = await fetch(url, {
				signal: controller.signal,
				...apiKey === void 0 || apiKey.length === 0 ? {} : { headers: { authorization: `Bearer ${apiKey}` } }
			});
			if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
			return await res.json();
		} finally {
			clearTimeout(timer);
		}
	})();
	cache?.set(cacheKey, pending);
	return pending;
}
/**
* 供应商的 API key:先看 `apiKeyEnv` 指的环境变量,再退回 DSH 的凭据服务
* (`ctx.credentials.resolve`,pi-ai 自己也走这条)。两边都没有就不带鉴权头——
* 本地端点本来就不需要。任何一步抛错都吞掉:探测是尽力而为,不该拖垮启动。
*/
async function apiKeyOf(ctx, route) {
	const name = route.apiKeyEnv;
	if (typeof name !== "string" || name.length === 0) return void 0;
	const fromEnv = process.env[name];
	if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
	try {
		const hit = await ctx.get("credentials")?.resolve?.(name);
		return typeof hit?.value === "string" && hit.value.length > 0 ? hit.value : void 0;
	} catch {
		return;
	}
}
/** 把 llm-deck 报的档位梯子翻成 DSH 键位映射 + 房规 compat(deck 两条识别路径共用)。 */
function deckDetected(ladder, toggle) {
	const efforts = {};
	for (const effort of ladder) if (DSH_LEVELS.has(effort)) efforts[effort] = effort;
	const top = ladder[ladder.length - 1];
	if (efforts.max === void 0 && top !== void 0 && !Object.values(efforts).includes(top)) efforts.max = top;
	if (Object.keys(efforts).length === 0) return {
		reasoningEfforts: {},
		compat: deckRoom()
	};
	return {
		reasoningEfforts: toggle ? {
			off: null,
			...efforts
		} : efforts,
		compat: {
			...deckRoom(),
			thinkingFormat: "qwen",
			supportsReasoningEffort: true
		}
	};
}
/** llm-deck 的房规 compat:qwen 模板不认 developer 角色与 store 字段,发了会 500。 */
function deckRoom() {
	return {
		supportsDeveloperRole: false,
		supportsStore: false
	};
}
/**
* llm-deck:先读 /v1/models 里内联的 `reasoning`(新版形状,ladderOf 同款优先)——
* 读不到才按 instance_id 对 /api/models 的能力表(旧版形状)。两条路径都不通时返回
* "只有房规"的结论而不是 undefined:确认对面是 llm-deck,只是它暂时不知道这个模型
* 的能力(模型还没在它那边加载);generic 清单探测不该被这条早退挡掉的部分由调用方
* detect() 的顺序保证。
*/
async function probeDeck(root, modelId, apiKey, cache) {
	const servable = ((await fetchJson(`${root}/v1/models`, apiKey, cache)).data ?? []).find((m) => m.id === modelId);
	if (servable === void 0) return void 0;
	const direct = servable.reasoning;
	if (direct?.supported === true && (direct.efforts?.length ?? 0) > 0) return deckDetected([...direct.efforts ?? []], direct.toggle === true);
	if (direct?.supported === false) return {
		reasoningEfforts: {},
		compat: deckRoom()
	};
	const instance = servable.instance_id;
	if (instance === void 0) return void 0;
	const caps = ((await fetchJson(`${root}/api/models`, apiKey, cache)).models ?? []).find((m) => m.activeInstanceId === instance)?.reasoningCapabilities;
	if (caps?.supported !== true) return {
		reasoningEfforts: {},
		compat: deckRoom()
	};
	return deckDetected([...caps.efforts ?? []], caps.supportsToggle === true);
}
/** llama.cpp:chat_template 带 enable_thinking 就能开关思考。 */
async function probeLlamaCpp(root, apiKey, cache) {
	const props = await fetchJson(`${root}/props`, apiKey, cache);
	if (typeof props.chat_template !== "string" || !props.chat_template.includes("enable_thinking")) return void 0;
	return {
		reasoningEfforts: {
			off: null,
			high: "high"
		},
		compat: { thinkingFormat: "qwen-chat-template" }
	};
}
/**
* 通用 OpenAI 风格清单:有些网关在 `/v1/models` 的条目里直接声明思考能力——
* OpenRouter 用 `supported_parameters: ["reasoning", …]`,另一些直接给
* `reasoning: {efforts: [...]}`。只认这两种明写的形状,**读不出就返回 undefined,
* 一个字节都不往用户配置里写**(网关不报能力时猜一套档位,发出去就是 400)。
*/
async function probeOpenAiListing(root, modelId, apiKey, cache) {
	const entry = ((await fetchJson(`${root}/v1/models`, apiKey, cache)).data ?? []).find((m) => m.id === modelId);
	if (entry === void 0) return void 0;
	const declared = entry.reasoning?.efforts ?? entry.reasoning_efforts;
	const ladder = Array.isArray(declared) ? declared.filter((x) => typeof x === "string") : [];
	const paramSaysReasoning = (Array.isArray(entry.supported_parameters) ? entry.supported_parameters : []).some((p) => typeof p === "string" && /^reasoning(_effort)?$/.test(p));
	if (ladder.length === 0 && !paramSaysReasoning) return void 0;
	const efforts = {};
	for (const effort of ladder.length > 0 ? ladder : [
		"minimal",
		"low",
		"medium",
		"high"
	]) if (DSH_LEVELS.has(effort)) efforts[effort] = effort;
	const top = ladder[ladder.length - 1];
	if (efforts.max === void 0 && top !== void 0 && !Object.values(efforts).includes(top)) efforts.max = top;
	if (Object.keys(efforts).length === 0) return void 0;
	return {
		reasoningEfforts: {
			off: null,
			...efforts
		},
		compat: { supportsReasoningEffort: true }
	};
}
/** 对一个条目探测;拿不到任何结论返回 undefined。 */
async function detect(baseURL, modelId, apiKey, cache) {
	const root = baseURL.replace(/\/v1\/?$/, "").replace(/\/$/, "");
	try {
		const deck = await probeDeck(root, modelId, apiKey, cache);
		if (deck !== void 0) return deck;
	} catch {}
	try {
		const llama = await probeLlamaCpp(root, apiKey, cache);
		if (llama !== void 0) return llama;
	} catch {}
	try {
		return await probeOpenAiListing(root, modelId, apiKey, cache);
	} catch {
		return;
	}
}
/**
* 已声明映射的条目只算一件事:梯子顶端没被任何键指着、且 `max` 空着 → 补 `max: <梯顶>`。
* 不碰任何已写的键;映射里有不在梯子上的值(用户手写的自定义 wire)就当作用户自己
* 的安排,不动。幂等:补过一次条件即不再成立。
*/
async function topUpPatch(baseURL, entry, apiKey, cache) {
	const mapping = entry.reasoningEfforts;
	if (mapping === void 0 || mapping === false || mapping.max !== void 0) return void 0;
	let found;
	try {
		found = await ladderOf(baseURL, entry.id, apiKey, cache);
	} catch {
		return;
	}
	const top = found?.ladder[found.ladder.length - 1];
	if (found === void 0 || top === void 0) return void 0;
	const values = Object.values(mapping).filter((v) => typeof v === "string");
	if (values.includes(top) || values.some((v) => !found.ladder.includes(v))) return void 0;
	return {
		kind: "topup",
		wire: top
	};
}
/**
* 一轮扫描:没写 reasoningEfforts 的条目做全量探测;已有映射的只看要不要补 max。
* **三种协议都扫**(openai-completions / openai-responses / anthropic-messages):
* `reasoningEfforts` 是模型级字段,pi-ai 的 responses 适配器同样读它生成
* thinkingLevelMap 并发 `reasoning: {effort}`——早先只扫 completions,导致
* responses 路线的模型永远没人给它补档位,滑块只能显示"未提供思考强度档位"。
* 探测是形状识别:端点答不上来就什么都不写。
*
* 返回仍缺档位的模型数(探测没过、且用户没显式写 `false`)——调用方据此决定要不要
* 排一次延迟重扫:模型"加了但还没在端点上加载"是 llm-deck 的常态,过一会它可服务了
* 就该自动补上,不该非要用户去点滑块的刷新钮。
*/
async function probeOnce(ctx, active) {
	const pi = readSettingsNamespace(ctx, NS_PIAI);
	let missing = 0;
	for (const [key, provider] of Object.entries(pi?.providers ?? {})) {
		if (parseEffortRoute(key) !== void 0) continue;
		if (provider.baseURL === void 0) continue;
		const apiKey = await apiKeyOf(ctx, provider);
		const models = provider.models ?? [];
		const cache = /* @__PURE__ */ new Map();
		const patches = await Promise.all(models.map(async (entry) => {
			const declared = entry.reasoningEfforts;
			if (declared === false) return void 0;
			if (declared !== void 0 && Object.keys(declared).length > 0) return topUpPatch(provider.baseURL, entry, apiKey, cache);
			const found = await detect(provider.baseURL, entry.id, apiKey, cache);
			return found === void 0 ? void 0 : {
				kind: "full",
				found
			};
		}));
		missing += patches.filter((p, i) => {
			if (p !== void 0 && (p.kind === "topup" || Object.keys(p.found.reasoningEfforts).length > 0)) return false;
			const declared = models[i]?.reasoningEfforts;
			return declared !== false && (declared === void 0 || Object.keys(declared).length === 0);
		}).length;
		if (!active()) return 0;
		if (patches.every((p) => p === void 0)) continue;
		const revision = settingsRevision(ctx, NS_PIAI);
		const latest = readSettingsNamespace(ctx, NS_PIAI)?.providers?.[key];
		if (latest?.baseURL !== provider.baseURL || latest?.api !== provider.api) continue;
		const currentModels = latest.models ?? [];
		const next = currentModels.map((entry) => {
			const index = models.findIndex((model) => model.id === entry.id);
			if (index < 0 || JSON.stringify(entry.reasoningEfforts) !== JSON.stringify(models[index]?.reasoningEfforts)) return entry;
			const patch = patches[index];
			if (entry === void 0 || patch === void 0) return entry;
			if (patch.kind === "topup") {
				const mapping = entry.reasoningEfforts;
				ctx.logger.info(`model-probe: ${key}/${entry.id} 梯顶 "${patch.wire}" 没有键,补 max → ${patch.wire}`);
				return {
					...entry,
					reasoningEfforts: {
						...mapping,
						max: patch.wire
					}
				};
			}
			const compat = { ...entry.compat ?? {} };
			for (const [field, value] of Object.entries(compatFor(provider.api, patch.found.compat))) {
				if (Object.hasOwn(compat, field)) continue;
				compat[field] = value;
			}
			const out = {
				...entry,
				compat
			};
			if (Object.keys(patch.found.reasoningEfforts).length > 0) out.reasoningEfforts = patch.found.reasoningEfforts;
			const levels = Object.keys(patch.found.reasoningEfforts);
			ctx.logger.info(`model-probe: ${key}/${entry.id} 探得${levels.length > 0 ? `思考档位 [${levels.join(", ")}]` : "端点房规"},已补齐`);
			return out;
		});
		if (JSON.stringify(next) === JSON.stringify(currentModels) || !active()) continue;
		await mutateSettingsNamespace(ctx, NS_PIAI, [{
			op: "set",
			path: [
				"providers",
				key,
				"models"
			],
			value: next
		}], revision);
	}
	return missing;
}
/**
* 把一次探测结论写进条目(刷新钮用):重读最新 models、按 id 定位、compat 按协议裁剪后
* 只补用户没写过的字段、档位表整张换上。重读再写是因为探测期间配置可能已被别处改过;
* settings 路径不支持数组下标(字符串下标会把 models 变成对象),所以整段重写 models。
*/
async function commitDetected(ctx, at, found) {
	const revision = settingsRevision(ctx, NS_PIAI);
	const route = readSettingsNamespace(ctx, NS_PIAI)?.providers?.[at.key];
	if (route?.baseURL !== at.baseURL || route?.api !== at.api) return;
	const models = route?.models ?? [];
	const index = models.findIndex((m) => m.id === at.modelId);
	const entry = models[index];
	if (entry === void 0) return;
	const compat = { ...entry.compat ?? {} };
	let changed = false;
	for (const [field, value] of Object.entries(compatFor(at.api, found.compat))) {
		if (Object.hasOwn(compat, field)) continue;
		compat[field] = value;
		changed = true;
	}
	const patched = {
		...entry,
		compat
	};
	if (Object.keys(found.reasoningEfforts).length > 0) {
		patched.reasoningEfforts = found.reasoningEfforts;
		changed = true;
	}
	if (!changed) return;
	const next = models.map((m, i) => i === index ? patched : m);
	await mutateSettingsNamespace(ctx, NS_PIAI, [{
		op: "set",
		path: [
			"providers",
			at.key,
			"models"
		],
		value: next
	}], revision);
	const levels = Object.keys(found.reasoningEfforts);
	ctx.logger.info(`model-probe: ${at.key}/${entry.id} 探得${levels.length > 0 ? `思考档位 [${levels.join(", ")}]` : "端点房规"},已补齐`);
}
/** llm-deck:/v1/models 直接带 reasoning;老版本没有就退回 /api/models 的能力表。 */
async function ladderOf(baseURL, modelId, apiKey, cache) {
	const root = baseURL.replace(/\/v1\/?$/, "").replace(/\/$/, "");
	const servable = ((await fetchJson(`${root}/v1/models`, apiKey, cache)).data ?? []).find((m) => m.id === modelId);
	if (servable === void 0) return void 0;
	const direct = servable.reasoning;
	if (direct?.supported !== false && (direct?.efforts?.length ?? 0) > 0) return {
		ladder: [...direct?.efforts ?? []],
		toggle: direct?.toggle === true
	};
	if (servable.instance_id === void 0) return void 0;
	const caps = ((await fetchJson(`${root}/api/models`, apiKey, cache)).models ?? []).find((m) => m.activeInstanceId === servable.instance_id)?.reasoningCapabilities;
	if (caps?.supported !== true || (caps.efforts?.length ?? 0) === 0) return void 0;
	return {
		ladder: [...caps.efforts ?? []],
		toggle: caps.supportsToggle === true
	};
}
function findEntry(ctx, provider, model) {
	const route = readSettingsNamespace(ctx, NS_PIAI)?.providers?.[provider];
	if (route?.baseURL === void 0) return void 0;
	const models = route.models ?? [];
	const index = models.findIndex((m) => m.id === model);
	if (index === -1) return void 0;
	return {
		key: provider,
		baseURL: route.baseURL,
		route,
		models,
		index
	};
}
/**
* GET ?provider=&model= → `{ ladder, toggle, mapping, refreshable }`;非 llm-deck / 不认识的模型给空梯子。
* PUT {provider, model, key, wire} → 建立独立档位路由并返回 selection。
*/
async function handleEffortLadder(ctx, req, res, scope) {
	if (scope.get().optThinkEffort !== true) {
		respondJson(res, 404, { error: "optThinkEffort disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	if (req.method === "GET") {
		const params = new URL(req.url ?? "", "http://localhost").searchParams;
		const provider = params.get("provider") ?? "";
		const model = params.get("model") ?? "";
		const entry = findEntry(ctx, provider, model);
		if (entry === void 0) {
			respondJson(res, 200, {
				ladder: [],
				toggle: false,
				mapping: {},
				refreshable: false
			});
			return;
		}
		const mapping = entry.models[entry.index]?.reasoningEfforts;
		let found;
		try {
			found = await ladderOf(entry.baseURL, model, await apiKeyOf(ctx, entry.route));
		} catch {
			found = void 0;
		}
		respondJson(res, 200, {
			ladder: found?.ladder ?? [],
			toggle: found?.toggle ?? false,
			mapping: mapping === void 0 || mapping === false ? {} : mapping,
			refreshable: true
		});
		return;
	}
	if (req.method !== "PUT") {
		res.writeHead(405, { allow: "GET, PUT" });
		res.end();
		return;
	}
	let body;
	try {
		body = JSON.parse(await readBody(req, 4096));
	} catch {
		respondJson(res, 400, { error: "请求体不是 JSON" });
		return;
	}
	const { provider, model, key, wire } = body;
	if (body.op === "refresh") {
		if (typeof provider !== "string" || typeof model !== "string") {
			respondJson(res, 400, { error: "provider / model 缺失" });
			return;
		}
		const hit = findEntry(ctx, provider, model);
		if (hit === void 0) {
			respondJson(res, 404, { error: "模型不在 llm-pi-ai 配置里" });
			return;
		}
		const apiKey = await apiKeyOf(ctx, hit.route);
		const current = hit.models[hit.index];
		const declared = current?.reasoningEfforts;
		if (declared === void 0 || declared !== false && Object.keys(declared).length === 0) {
			const found = await detect(hit.baseURL, model, apiKey);
			if (found !== void 0) await commitDetected(ctx, {
				key: hit.key,
				api: hit.route.api,
				baseURL: hit.baseURL,
				modelId: model
			}, found);
		} else if (declared !== false && current !== void 0) {
			const patch = await topUpPatch(hit.baseURL, current, apiKey);
			if (patch?.kind === "topup") {
				const revision = settingsRevision(ctx, NS_PIAI);
				const fresh = findEntry(ctx, provider, model);
				const entry = fresh?.models[fresh.index];
				if (fresh?.baseURL === hit.baseURL && fresh?.route.api === hit.route.api && entry?.reasoningEfforts !== void 0 && entry.reasoningEfforts !== false) {
					const next = fresh.models.map((m, i) => i === fresh.index ? {
						...m,
						reasoningEfforts: {
							...entry.reasoningEfforts,
							max: patch.wire
						}
					} : m);
					await mutateSettingsNamespace(ctx, NS_PIAI, [{
						op: "set",
						path: [
							"providers",
							fresh.key,
							"models"
						],
						value: next
					}], revision);
				}
			}
		}
		const after = findEntry(ctx, provider, model);
		const mapping = after?.models[after.index]?.reasoningEfforts;
		let ladder;
		try {
			ladder = await ladderOf(hit.baseURL, model, apiKey);
		} catch {
			ladder = void 0;
		}
		respondJson(res, 200, {
			ladder: ladder?.ladder ?? [],
			toggle: ladder?.toggle ?? false,
			mapping: mapping === void 0 || mapping === false ? {} : mapping,
			refreshable: true
		});
		return;
	}
	if (typeof provider !== "string" || typeof model !== "string" || typeof key !== "string" || typeof wire !== "string") {
		respondJson(res, 400, { error: "provider / model / key / wire 缺失" });
		return;
	}
	if (!DSH_LEVELS.has(key)) {
		respondJson(res, 400, { error: `key 必须是 pi-ai 的档位键之一(不含 off)` });
		return;
	}
	const entry = findEntry(ctx, provider, model);
	if (entry === void 0) {
		respondJson(res, 404, { error: "模型不在 llm-pi-ai 配置里" });
		return;
	}
	const current = entry.models[entry.index];
	if (current === void 0 || current.reasoningEfforts === void 0 || current.reasoningEfforts === false) {
		respondJson(res, 409, { error: "模型未声明思考档位,先让探测补齐或手写 reasoningEfforts" });
		return;
	}
	let found;
	try {
		found = await ladderOf(entry.baseURL, model, await apiKeyOf(ctx, entry.route));
	} catch {
		found = void 0;
	}
	if (found === void 0 || !found.ladder.includes(wire)) {
		respondJson(res, 400, { error: `模型没有报过档位 "${wire}"` });
		return;
	}
	const revision = settingsRevision(ctx, NS_PIAI);
	const fresh = findEntry(ctx, provider, model);
	const latest = fresh?.models[fresh.index];
	if (fresh?.baseURL !== entry.baseURL || fresh?.route.api !== entry.route.api || !latest?.reasoningEfforts) {
		respondJson(res, 409, { error: "模型配置在探测期间发生变化，请重试" });
		return;
	}
	if (parseEffortRoute(provider) !== void 0) {
		respondJson(res, 400, { error: "请使用原始模型路由选择档位" });
		return;
	}
	const alias = effortRouteId({
		provider,
		model,
		key,
		wire
	});
	const mapping = {
		...latest.reasoningEfforts,
		[key]: wire
	};
	const route = {
		...fresh.route,
		displayName: `${fresh.route.displayName ?? provider} · ${wire}`,
		models: [{
			...latest,
			reasoningEfforts: mapping
		}]
	};
	await mutateSettingsNamespace(ctx, NS_PIAI, [{
		op: "set",
		path: ["providers", alias],
		value: route
	}], revision);
	respondJson(res, 200, { selection: {
		provider: alias,
		model,
		reasoningEffort: key
	} });
}
/**
* Register the effort-ladder route (feature-gated by the slider switch).
* @param ctx - plugin context carrying webServer and settings.
* @param scope - the toolbox settings scope.
* @returns the route registration disposer.
*/
function installEffortLadderRoute(ctx, scope) {
	let disposed = false;
	let tail = Promise.resolve();
	const reconcile = () => {
		tail = tail.then(() => afterConfigChange(async () => {
			if (disposed) return;
			const revision = settingsRevision(ctx, NS_PIAI);
			const providers = readSettingsNamespace(ctx, NS_PIAI)?.providers ?? {};
			const ops = [];
			for (const [id, old] of Object.entries(providers)) {
				const alias = parseEffortRoute(id);
				if (alias === void 0) continue;
				const base = providers[alias.provider];
				const model = base?.models?.find((row) => row.id === alias.model);
				if (base === void 0 || model === void 0) {
					ops.push({
						op: "unset",
						path: ["providers", id]
					});
					continue;
				}
				const value = {
					...base,
					displayName: `${base.displayName ?? alias.provider} · ${alias.wire}`,
					models: [{
						...model,
						reasoningEfforts: {
							...model.reasoningEfforts || {},
							[alias.key]: alias.wire
						}
					}]
				};
				if (JSON.stringify(old) !== JSON.stringify(value)) ops.push({
					op: "set",
					path: ["providers", id],
					value
				});
			}
			if (ops.length > 0 && !disposed) await mutateSettingsNamespace(ctx, NS_PIAI, ops, revision);
		}, ctx)).catch((error) => {
			ctx.logger.warn(`effort route sync failed: ${String(error)}`);
		});
	};
	const unlisten = ctx.on("settings/document-updated", (ns) => {
		if (ns === NS_PIAI) reconcile();
	});
	reconcile();
	const unregister = ctx.webServer.register({
		kind: "exact",
		path: EFFORT_LADDER_ROUTE_PATH,
		handler: (req, res) => {
			handleEffortLadder(ctx, req, res, scope).catch((error) => {
				respondJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
			});
		}
	});
	return () => {
		disposed = true;
		unlisten();
		unregister();
	};
}
/** 未探到档位的模型的重扫节奏:模型可能"先加进配置、后才在端点上加载"(llm-deck
*  单模型服务的常态),错过添加那一刻就再也等不到触发——所以排三次延迟重扫兜底;
*  端点一直不报能力就停,等下一次配置变化或重启再武装,不无限轮询。 */
const RETRY_DELAYS_MS = [
	6e4,
	3e5,
	9e5
];
/** 安装:开关开着就启动扫一遍 + 监听 llm-pi-ai 变化对新条目补探 + 未探到的延迟重扫。 */
function installModelProbe(ctx, scope) {
	let disposed = false;
	const active = () => !disposed && scope.get().modelProbe !== false;
	let chain = Promise.resolve();
	let retryTimer;
	let retryStep = 0;
	const clearRetry = () => {
		if (retryTimer !== void 0) clearTimeout(retryTimer);
		retryTimer = void 0;
	};
	const run = () => {
		clearRetry();
		if (!active()) return;
		chain = chain.then(() => active() ? probeOnce(ctx, active) : 0).then((missing) => {
			if (missing === 0 || !active()) return;
			const delay = RETRY_DELAYS_MS[retryStep];
			if (delay === void 0) return;
			retryStep += 1;
			retryTimer = setTimeout(run, delay);
		}).catch((error) => {
			ctx.logger.warn(`model-probe: 探测失败: ${error instanceof Error ? error.message : String(error)}`);
		});
	};
	run();
	const timers = [1e4, 4e4].map((delay) => setTimeout(run, delay));
	const unwatch = scope.watch(() => {
		run();
	});
	const unlisten = ctx.on("settings/document-updated", (ns) => {
		if (ns === NS_PIAI) {
			retryStep = 0;
			run();
		}
	});
	return () => {
		disposed = true;
		for (const timer of timers) clearTimeout(timer);
		clearRetry();
		unwatch();
		unlisten();
	};
}
//#endregion
//#region src/activity-feed.ts
/**
* 活动快报(`/ypuddin/activity`)— 工作台角钮左边那个活动面板的宿主数据口:一个
* 会话此刻"正在发生什么"的四切面,全部从会话日志推导(冷/热会话一致,重放即得):
*   - 「智能体」:子代理 spawn 工具调用 + "started subagent <id>" 结果 + 后续
*     "Background subagent <id> finished/failed" 通知消息 → 运行中/完成/失败;
*   - 「进程」:bash run_in_background 调用 + 结果里的 jobId + "background job
*     <id> finished [status: …]" 通知 → 同上;
*   - 「产物」:复用工作台的日志重放推导(和对话区每轮「产物」脚注同一套词汇);
*   - 「来源」:日志里 read/grep/glob 系列工具调用的文件参数(agent 读过/搜过的)。
* 不走 jobs 注册表:continuable 模式的子代理(当前默认)根本不在册,而日志对
* 一次性与 continuable、实时与历史一视同仁。
* 轮询友好:响应带 maxSeq(最长的已处理日志序),客户端不变就不重渲。
*
* @module @ypuddin-neko/ypuddin-dsh-tools/activity-feed
*/
/** 路由路径;回路级鉴权与 workbench 路由一致(仅本机/经插件代理)。 */
const ACTIVITY_ROUTE_PATH = "/ypuddin/activity";
/** 读类工具的集合:`tool/call` 的 name 落在里面就抽它的文件参数当「来源」。 */
const READ_TOOLS = /* @__PURE__ */ new Set([
	"read",
	"grep",
	"glob",
	"read_image"
]);
/** 子代理委派工具(standard 的 subagent、轻量预设的 subagent_spawn、fork 变体)。 */
const SUBAGENT_TOOLS = /* @__PURE__ */ new Set([
	"subagent",
	"subagent_spawn",
	"subagent_fork"
]);
/** 取事件 data 里工具调用/结果的公共字段。 */
function callFields(ev) {
	const data = ev.data;
	if (data === void 0 || typeof data.callId !== "string" || typeof data.name !== "string" || typeof data.arguments !== "string") return void 0;
	try {
		return {
			callId: data.callId,
			name: data.name,
			args: JSON.parse(data.arguments)
		};
	} catch {
		return;
	}
}
/** Normalize v3/v4 result messages before extracting notices and status. */
function resultText(ev) {
	const result = toolResultOf(ev.data);
	if (result === void 0) return void 0;
	const texts = result.content.filter((block) => block?.type === "text").map((block) => String(block.text));
	return {
		callId: result.callId,
		text: texts.join("\n"),
		isError: result.isError
	};
}
/** 用户消息里的文本块(子代理/后台任务的完成通知都是 user 消息)。 */
function messageTexts(ev) {
	const data = ev.data;
	if (!Array.isArray(data?.content)) return [];
	return data.content.filter((b) => b?.type === "text").map((b) => String(b.text));
}
/** 一趟扫完:来源 + 智能体 + 进程 + maxSeq。 */
function extractActivity(events, root, sessionId, originalRoot = root) {
	const sourcesByPath = /* @__PURE__ */ new Map();
	const agentByCall = /* @__PURE__ */ new Map();
	const agentByChild = /* @__PURE__ */ new Map();
	const procByCall = /* @__PURE__ */ new Map();
	const procByJob = /* @__PURE__ */ new Map();
	const visibleProcesses = /* @__PURE__ */ new Set();
	const jobControls = /* @__PURE__ */ new Map();
	let maxSeq = 0;
	let remoteHost = false;
	let directory = originalRoot;
	for (const raw of events) {
		const ev = raw;
		if (ev === null || typeof ev !== "object") continue;
		const seq = typeof ev.seq === "number" ? ev.seq : 0;
		if (seq > maxSeq) maxSeq = seq;
		const time = typeof ev.time === "number" ? ev.time : null;
		if (ev.type === "workspace-root/change") {
			const { cwd, host } = ev.data ?? {};
			remoteHost = host !== void 0;
			if (typeof cwd === "string" && isAbsolute(cwd)) directory = cwd;
			continue;
		}
		if (ev.type === "job/registered" || ev.type === "job/settled") {
			const data = ev.data;
			if (data === void 0 || typeof data.jobId !== "string" || !isShellJobId(data.jobId) || sessionId !== void 0 && data.owner !== sessionId || typeof data.startedAt !== "number") continue;
			const callId = typeof data.toolCall?.callId === "string" ? data.toolCall.callId : void 0;
			const row = procByJob.get(data.jobId) ?? (callId === void 0 ? void 0 : procByCall.get(callId)) ?? {
				id: data.jobId,
				callId,
				label: typeof data.label === "string" ? data.label : data.jobId,
				status: "running",
				detail: null,
				startedAt: data.startedAt,
				finishedAt: null
			};
			const key = callId ?? data.jobId;
			row.id = data.jobId;
			row.startedAt = data.startedAt;
			row.jobResultAt = time ?? data.startedAt;
			if (ev.type === "job/settled") {
				row.status = typeof data.status === "string" ? data.status : "failed";
				row.finishedAt = typeof data.finishedAt === "number" ? data.finishedAt : time;
				row.detail = typeof data.detail === "string" ? data.detail : row.detail;
			}
			procByCall.set(key, row);
			procByJob.set(data.jobId, row);
			visibleProcesses.add(key);
			continue;
		}
		if (ev.type === "tool/call") {
			const call = callFields(ev);
			if (call === void 0) continue;
			if (SUBAGENT_TOOLS.has(call.name)) {
				const row = {
					id: call.callId,
					label: typeof call.args.description === "string" ? call.args.description : typeof call.args.prompt === "string" ? call.args.prompt.slice(0, 60) : "子代理",
					status: "running",
					detail: null,
					startedAt: time ?? 0,
					finishedAt: null
				};
				agentByCall.set(call.callId, row);
				continue;
			}
			if ([
				"job_output",
				"job_list",
				"job_kill"
			].includes(call.name)) {
				jobControls.set(call.callId, {
					name: call.name,
					id: typeof call.args.job_id === "string" ? call.args.job_id : void 0
				});
				continue;
			}
			if ((call.name === "bash" || call.name === "pwsh") && typeof call.args.command === "string") {
				if (call.args.run_in_background === true) visibleProcesses.add(call.callId);
				procByCall.set(call.callId, {
					id: call.callId,
					callId: call.callId,
					label: call.args.command,
					status: "running",
					detail: null,
					startedAt: time ?? 0,
					finishedAt: null
				});
				continue;
			}
			if (!remoteHost && READ_TOOLS.has(call.name)) {
				const given = call.args.file_path ?? call.args.path;
				if (typeof given !== "string" || given.length === 0) continue;
				const path = directory === void 0 ? given : resolve(directory, given);
				const prev = sourcesByPath.get(path);
				sourcesByPath.set(path, {
					count: (prev?.count ?? 0) + 1,
					lastSeq: Math.max(prev?.lastSeq ?? 0, seq),
					lastTime: time ?? prev?.lastTime ?? null
				});
			}
			continue;
		}
		if (ev.type === "tool/result") {
			const result = resultText(ev);
			if (result === void 0) continue;
			const control = jobControls.get(result.callId);
			if (control !== void 0 && !result.isError) {
				const update = (id, status) => {
					const row = id === void 0 ? void 0 : procByJob.get(id);
					if (row === void 0) return;
					row.status = status;
					row.finishedAt = status === "running" || status === "stopping" ? null : row.finishedAt ?? time;
				};
				if (control.name === "job_output") {
					const status = [...result.text.matchAll(/^\[status: (running|stopping|completed|killed|failed)\b[^\]]*\]\s*$/gm)].at(-1)?.[1];
					if (status !== void 0) update(control.id, status);
				} else if (control.name === "job_list") for (const match of result.text.matchAll(new RegExp(`^(${SHELL_JOB_ID_SOURCE}) \\[(?:bash|pwsh)\\] (running|stopping|completed|killed|failed)\\b`, "gm"))) update(match[1], match[2]);
				else if (result.text.includes("requested cancellation")) update(control.id, "stopping");
				continue;
			}
			const agent = agentByCall.get(result.callId);
			if (agent !== void 0) {
				if (result.isError) {
					agent.status = "failed";
					agent.detail = result.text.slice(0, 200);
					agent.finishedAt = time;
				} else {
					const child = /started subagent ([A-Za-z0-9_./-]+)/.exec(result.text)?.[1];
					if (child !== void 0) {
						agent.id = child;
						agentByChild.set(child, agent);
					} else {
						agent.status = "completed";
						agent.finishedAt = time;
					}
				}
				continue;
			}
			const proc = procByCall.get(result.callId);
			if (proc !== void 0) {
				if (result.isError) {
					proc.status = "failed";
					proc.detail = result.text.slice(0, 200);
					proc.finishedAt = time;
				} else {
					const job = new RegExp(`(?:started background job|moved to background job) (${SHELL_JOB_ID_SOURCE})\\b`).exec(result.text)?.[1];
					if (job !== void 0) {
						proc.id = job;
						if (time !== null) proc.jobResultAt = time;
						procByJob.set(job, proc);
						visibleProcesses.add(result.callId);
					}
				}
			}
			continue;
		}
		if (ev.type === "user/message") for (const text of messageTexts(ev)) {
			const doneAgent = /Background subagent ([A-Za-z0-9_./-]+) (finished|failed|killed|cancelled|was stopped|ran out of room|declined the task|ended abnormally)/.exec(text);
			if (doneAgent !== null) {
				const row = agentByChild.get(doneAgent[1]);
				if (row !== void 0 && row.finishedAt === null) {
					row.status = doneAgent[2] === "finished" ? "completed" : [
						"was stopped",
						"killed",
						"cancelled"
					].includes(doneAgent[2]) ? "cancelled" : "failed";
					row.finishedAt = time;
				}
			}
			const doneJob = new RegExp(`background job (${SHELL_JOB_ID_SOURCE}) \\(([^)]*)\\) finished \\[status: (\\w+)[^\\]]*\\]`).exec(text);
			if (doneJob !== null) {
				const row = procByJob.get(doneJob[1]);
				if (row !== void 0 && row.finishedAt === null) {
					row.status = doneJob[3] === "completed" ? "completed" : doneJob[3];
					row.detail = doneJob[2];
					row.finishedAt = time;
				}
			}
		}
	}
	const byRecent = (a, b) => b.startedAt - a.startedAt;
	const runningFirst = (a, b) => {
		return (a.status === "running" ? 0 : 1) - (b.status === "running" ? 0 : 1) || byRecent(a, b);
	};
	return {
		sources: [...sourcesByPath.entries()].map(([path, row]) => ({
			path,
			rel: root === void 0 ? null : workspaceRelativeFile(root, path),
			count: row.count,
			lastSeq: row.lastSeq,
			lastTime: row.lastTime
		})).sort((a, b) => b.lastSeq - a.lastSeq).slice(0, 30),
		agents: [...agentByCall.values()].sort(runningFirst).slice(0, 20),
		processes: [...procByCall.entries()].filter(([id]) => visibleProcesses.has(id)).map(([, row]) => row).sort(runningFirst).slice(0, 20),
		maxSeq
	};
}
async function handleGet(ctx, res, url) {
	const sessionId = new URL(url, "http://localhost").searchParams.get("session") ?? "";
	if (sessionId.length === 0 || sessionId.length > 200) {
		respondJson(res, 400, { error: "session 缺失" });
		return;
	}
	const root = await resolveSessionCwd(ctx, sessionId);
	const activity = extractActivity(await sessionEvents(ctx, sessionId), root, sessionId, await resolveSessionCwd(ctx, sessionId, true));
	const jobs = ctx.get("jobs");
	try {
		for (const job of jobs?.list(sessionId) ?? []) {
			if (job.owner !== sessionId) continue;
			const row = activity.processes.find((row) => row.id === job.id && row.startedAt <= job.startedAt && row.jobResultAt !== void 0 && job.startedAt <= row.jobResultAt);
			if (row === void 0) continue;
			row.status = job.status;
			row.finishedAt = job.finishedAt ?? null;
			row.detail = job.detail ?? row.detail;
		}
	} catch {}
	const deliverables = root === void 0 ? { items: [] } : await listDeliverables(ctx, sessionId, root);
	respondJson(res, 200, {
		agents: activity.agents,
		jobs: activity.processes,
		deliverables: deliverables.items.slice(0, 30),
		sources: activity.sources,
		maxSeq: activity.maxSeq
	});
}
/** 安装:功能开着才注册路由;关着返回 404,客户端面板不显示。 */
function installActivityFeed(ctx, scope) {
	let dispose;
	const sync = () => {
		const on = scope.get().activityEnabled !== false;
		if (on && dispose === void 0) dispose = ctx.webServer.register({
			kind: "exact",
			path: ACTIVITY_ROUTE_PATH,
			handler: (req, res) => {
				if (denied(req)) {
					respondJson(res, 403, { error: "forbidden" });
					return;
				}
				if (req.method !== "GET") {
					res.writeHead(405, { allow: "GET" });
					res.end();
					return;
				}
				handleGet(ctx, res, req.url ?? "").catch((error) => {
					respondJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
				});
			}
		});
		else if (!on && dispose !== void 0) {
			const off = dispose;
			dispose = void 0;
			off();
		}
	};
	const unwatch = scope.watch(() => {
		sync();
	});
	sync();
	return () => {
		unwatch();
		dispose?.();
	};
}
//#endregion
//#region src/self-update.ts
/**
* 插件自更新 — check GitHub Releases for newer `@ypuddin-neko/ypuddin-dsh-tools`
* versions, stream the release `.tgz` to local disk with byte progress and
* digest verification, then hand off the local tarball to DSH's own
* `pluginManager` (remove old + install local tarball with `expected` guard
* and automatic rollback on failure).
*
* Why download locally first instead of passing the remote `.tgz` URL straight
* to `pnpm add`:
*  1. `pnpm` does not emit byte-level progress while downloading a 30+ MiB
*     remote tarball, so slow connections look frozen at `downloaded 0`.
*  2. Streaming via Node `fetch` inherits DSH's configured proxy dispatcher,
*     supports cancellation, and verifies the GitHub SHA-256 asset digest and
*     gzip header before touching the installed profile.
*  3. Under HMR, `removeBundle` disposes this plugin's own Cordis fiber before
*     `installBundle` mounts the replacement. Grabbing the unwrapped
*     `PluginManager` service (owned by DSH's root plugin-manager fiber) and
*     storing live state on `globalThis[STATE_SYMBOL]` lets the update finish
*     cleanly and lets the newly mounted version report the final status.
*
* @module @ypuddin-neko/ypuddin-dsh-tools/self-update
*/
/** HTTP route for checking and triggering plugin self-updates. */
const SELF_UPDATE_ROUTE_PATH = "/ypuddin/self-update";
const PACKAGE_NAME = "@ypuddin-neko/ypuddin-dsh-tools";
const GITHUB_REPO = "YPuddin-Neko/YPuddin-dsh-tools";
const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases`;
const ASSET_FILENAME_RE = /^ypuddin-neko-ypuddin-dsh-tools-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/;
const ALLOWED_DOWNLOAD_HOSTS = /* @__PURE__ */ new Set([
	"github.com",
	"objects.githubusercontent.com",
	"release-assets.githubusercontent.com",
	"github-releases.githubusercontent.com"
]);
const MAX_TARBALL_BYTES = 104857600;
const CHECK_TIMEOUT_MS = 15e3;
const DOWNLOAD_TIMEOUT_MS = 6e5;
const CORDIS_ORIGINAL$1 = Symbol.for("cordis.original");
const GLOBAL_STATE_SYMBOL = Symbol.for("ypuddin.dshTools.selfUpdateState");
/** Parse a strict semver string (optional leading `v`). */
function parseSemver(raw) {
	const cleaned = raw.trim().replace(/^v/i, "");
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned);
	if (match === null) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] === void 0 ? [] : match[4].split(".")
	};
}
/** Compare two semver strings: >0 if `a > b`, <0 if `a < b`, 0 if equal (or invalid). */
function compareSemver(a, b) {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	if (pa === null || pb === null) return 0;
	if (pa.major !== pb.major) return pa.major - pb.major;
	if (pa.minor !== pb.minor) return pa.minor - pb.minor;
	if (pa.patch !== pb.patch) return pa.patch - pb.patch;
	if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
	if (pa.prerelease.length === 0) return 1;
	if (pb.prerelease.length === 0) return -1;
	const max = Math.max(pa.prerelease.length, pb.prerelease.length);
	for (let i = 0; i < max; i += 1) {
		const left = pa.prerelease[i];
		const right = pb.prerelease[i];
		if (left === void 0) return -1;
		if (right === void 0) return 1;
		if (left === right) continue;
		const leftNum = /^\d+$/.test(left) ? Number(left) : null;
		const rightNum = /^\d+$/.test(right) ? Number(right) : null;
		if (leftNum !== null && rightNum !== null) return leftNum - rightNum;
		if (leftNum !== null) return -1;
		if (rightNum !== null) return 1;
		return left < right ? -1 : 1;
	}
	return 0;
}
/** Validate that a release download URL stays on official GitHub release hosts (or loopback in tests). */
function isAllowedReleaseAssetUrl(rawUrl, allowLoopback = false) {
	let url;
	try {
		url = new URL(rawUrl);
	} catch {
		return false;
	}
	if (allowLoopback && url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return ASSET_FILENAME_RE.test(basename(url.pathname));
	if (url.protocol !== "https:") return false;
	const host = url.hostname.toLowerCase();
	if (!ALLOWED_DOWNLOAD_HOSTS.has(host)) return false;
	if (host === "github.com") {
		const expectedPrefix = `/${GITHUB_REPO.toLowerCase()}/releases/download/`;
		if (!url.pathname.toLowerCase().startsWith(expectedPrefix)) return false;
	}
	return ASSET_FILENAME_RE.test(basename(url.pathname));
}
/** Extract the expected release tarball asset from a GitHub Releases API payload. */
function parseLatestRelease(payload, allowLoopback = false) {
	if (typeof payload !== "object" || payload === null) return null;
	const record = payload;
	if (record.draft === true) return null;
	const tagName = typeof record.tag_name === "string" ? record.tag_name.trim() : "";
	if (parseSemver(tagName) === null) return null;
	const version = tagName.replace(/^v/i, "");
	const assets = Array.isArray(record.assets) ? record.assets : [];
	let chosen;
	for (const item of assets) {
		if (typeof item !== "object" || item === null) continue;
		const asset = item;
		const assetName = typeof asset.name === "string" ? asset.name : "";
		const url = typeof asset.browser_download_url === "string" ? asset.browser_download_url : "";
		const match = ASSET_FILENAME_RE.exec(assetName);
		if (match === null || match[1] !== version) continue;
		if (!isAllowedReleaseAssetUrl(url, allowLoopback)) continue;
		chosen = asset;
		break;
	}
	if (chosen === void 0) return null;
	const rawDigest = typeof chosen.digest === "string" ? chosen.digest.trim().toLowerCase() : void 0;
	const assetDigest = rawDigest !== void 0 && /^sha256:[0-9a-f]{64}$/.test(rawDigest) ? rawDigest : void 0;
	return {
		version,
		tagName,
		releaseUrl: typeof record.html_url === "string" && /^https?:\/\//.test(record.html_url) ? record.html_url : `${GITHUB_RELEASES_PAGE_URL}/tag/${encodeURIComponent(tagName)}`,
		assetName: chosen.name,
		assetUrl: chosen.browser_download_url,
		assetSize: typeof chosen.size === "number" && Number.isFinite(chosen.size) && chosen.size > 0 ? chosen.size : void 0,
		assetDigest,
		publishedAt: typeof record.published_at === "string" ? record.published_at : void 0,
		releaseNotes: typeof record.body === "string" ? record.body.slice(0, 4e3) : void 0
	};
}
/** Determine whether the current profile's installation of this plugin can be auto-updated safely. */
async function inspectInstallSource(dir) {
	try {
		const raw = await readFile(join(dir, "package.json"), "utf8");
		const spec = JSON.parse(raw).dependencies?.[PACKAGE_NAME];
		if (typeof spec !== "string" || spec.trim() === "") return {
			kind: "unmanaged",
			canAutoUpdate: false,
			reason: "当前 profile 未通过依赖声明安装本插件"
		};
		const trimmed = spec.trim();
		if (trimmed.startsWith("link:")) return {
			kind: "local-link",
			spec: trimmed,
			canAutoUpdate: false,
			reason: "当前为本地开发目录链接，请通过 git pull 更新"
		};
		if (trimmed.startsWith("file:") && !/\.(?:tgz|tar\.gz)$/i.test(trimmed)) return {
			kind: "local-link",
			spec: trimmed,
			canAutoUpdate: false,
			reason: "当前为本地目录安装，请通过源码目录更新"
		};
		return {
			kind: "managed",
			spec: trimmed,
			canAutoUpdate: true
		};
	} catch {
		return {
			kind: "unmanaged",
			canAutoUpdate: false,
			reason: "无法读取当前 profile 的 package.json"
		};
	}
}
/** Default directory storing downloaded `.tgz` update packages outside the profile. */
function defaultUpdatesDir() {
	const env = process.env.DSH_HOME;
	const home = env !== void 0 && env.length > 0 ? env : join(homedir(), ".dsh");
	return join(home, "ypuddin-updates");
}
/** Unwrap Cordis's service proxy so the returned `PluginManager` survives this plugin's own fiber disposal. */
function unwrapPluginManager(ctx) {
	const raw = ctx.get("pluginManager");
	if (raw === void 0 || raw === null) return void 0;
	const original = raw[CORDIS_ORIGINAL$1];
	const candidate = typeof original === "object" && original !== null ? original : raw;
	if (typeof candidate.installBundle !== "function" || typeof candidate.removeBundle !== "function") return void 0;
	return candidate;
}
const TRANSIENT_UPDATE_PHASES = /* @__PURE__ */ new Set([
	"downloading",
	"removing",
	"installing",
	"restoring"
]);
const ACTIVE_STATUS_PHASES = /* @__PURE__ */ new Set([
	"checking",
	"downloading",
	"removing",
	"installing",
	"restoring"
]);
function stateMap() {
	const g = globalThis;
	if (!(g[GLOBAL_STATE_SYMBOL] instanceof Map)) g[GLOBAL_STATE_SYMBOL] = /* @__PURE__ */ new Map();
	return g[GLOBAL_STATE_SYMBOL];
}
/** Whether a self-update swap is currently active for `dir` (so disposal must not clear user preferences). */
function isSelfUpdateInProgress(dir = profileDir()) {
	const entry = stateMap().get(dir);
	if (entry === void 0 || entry.activeRun === void 0) return false;
	return entry.status.phase === "removing" || entry.status.phase === "installing" || entry.status.phase === "restoring";
}
function describeFailure(result, fallback) {
	if (result === void 0) return fallback;
	return [
		result.error?.diagnostic,
		result.error?.message,
		result.error?.code,
		result.packageResult?.output?.trim().split("\n").slice(-4).join("\n")
	].filter((part) => typeof part === "string" && part.trim().length > 0)[0] ?? fallback;
}
async function verifyGzipFile(filePath) {
	const handle = await open(filePath, "r");
	try {
		const header = Buffer.alloc(2);
		const { bytesRead } = await handle.read(header, 0, 2, 0);
		return bytesRead === 2 && header[0] === 31 && header[1] === 139;
	} finally {
		await handle.close();
	}
}
async function cleanupUnreferencedTarballs(updatesDir, currentProfileDir, keepFile) {
	let activeSpec = "";
	try {
		const raw = await readFile(join(currentProfileDir, "package.json"), "utf8");
		const manifest = JSON.parse(raw);
		if (typeof manifest.dependencies?.["@ypuddin-neko/ypuddin-dsh-tools"] === "string") activeSpec = manifest.dependencies[PACKAGE_NAME];
	} catch {
		return;
	}
	const entries = await readdir(updatesDir).catch(() => []);
	const keepBase = basename(keepFile);
	for (const name of entries) {
		if (name === keepBase) continue;
		if (!ASSET_FILENAME_RE.test(name) && !name.endsWith(".part")) continue;
		if (activeSpec.includes(name)) continue;
		await rm(join(updatesDir, name), { force: true }).catch(() => void 0);
	}
}
/** Stateful coordinator for checking releases and executing safe self-updates for one profile. */
var SelfUpdater = class {
	currentVersion;
	getProfileDir;
	getUpdatesDir;
	isDesktop;
	releaseApiUrl;
	allowLoopback;
	fetchImpl;
	getPluginManager;
	hasHmr;
	logger;
	constructor(deps = {}) {
		this.currentVersion = deps.currentVersion ?? PLUGIN_VERSION;
		this.getProfileDir = deps.profileDir ?? profileDir;
		this.getUpdatesDir = deps.updatesDir ?? defaultUpdatesDir;
		this.isDesktop = deps.isDesktop === true;
		this.releaseApiUrl = deps.releaseApiUrl ?? GITHUB_LATEST_RELEASE_URL;
		this.allowLoopback = deps.allowLoopbackDownloads === true;
		this.fetchImpl = deps.fetch ?? globalThis.fetch;
		this.getPluginManager = deps.getPluginManager ?? (() => void 0);
		this.hasHmr = deps.hasHmr ?? (() => true);
		this.logger = deps.logger ?? {
			info: () => void 0,
			warn: () => void 0
		};
		this.syncMountedVersion();
	}
	doneMessage(version, needsRestart) {
		if (needsRestart) return this.isDesktop ? `已更新到 v${version}，请从系统托盘或菜单完全退出并重启 DSH 后生效` : `已更新到 v${version}，重启 DSH 后生效`;
		return this.isDesktop ? `已更新到 v${version}（若页面版本未自动切换，请从系统托盘完全退出并重启 DSH）` : `已更新到 v${version}，刷新页面即可生效`;
	}
	syncMountedVersion() {
		const existing = stateMap().get(this.getProfileDir());
		if (existing === void 0) return;
		existing.mountedVersion = this.currentVersion;
		existing.status.currentVersion = this.currentVersion;
		existing.status.desktop = this.isDesktop;
		if (existing.status.latestVersion !== void 0) existing.status.hasUpdate = compareSemver(existing.status.latestVersion, this.currentVersion) > 0;
	}
	snapshotStatus(entry) {
		return {
			...entry.status,
			desktop: entry.status.desktop ?? this.isDesktop,
			active: entry.activeRun !== void 0 && ACTIVE_STATUS_PHASES.has(entry.status.phase)
		};
	}
	reconcileStaleEntry(entry) {
		if (entry.activeRun !== void 0 || !TRANSIENT_UPDATE_PHASES.has(entry.status.phase)) return;
		const targetVersion = entry.status.latestVersion;
		if (targetVersion !== void 0 && compareSemver(this.currentVersion, targetVersion) >= 0) {
			entry.status = {
				...entry.status,
				currentVersion: this.currentVersion,
				desktop: this.isDesktop,
				phase: "done",
				hasUpdate: false,
				needsRestart: false,
				needsRefresh: true,
				downloadedBytes: void 0,
				error: void 0,
				message: this.doneMessage(this.currentVersion, false),
				updatedAt: Date.now()
			};
			return;
		}
		entry.status = {
			...entry.status,
			currentVersion: this.currentVersion,
			desktop: this.isDesktop,
			phase: "idle",
			downloadedBytes: void 0,
			message: void 0,
			updatedAt: Date.now()
		};
	}
	slot() {
		const key = this.getProfileDir();
		const map = stateMap();
		let entry = map.get(key);
		if (entry === void 0) {
			entry = {
				mountedVersion: this.currentVersion,
				status: {
					currentVersion: this.currentVersion,
					installKind: "unmanaged",
					canAutoUpdate: false,
					desktop: this.isDesktop,
					phase: "idle",
					updatedAt: Date.now()
				}
			};
			map.set(key, entry);
		} else {
			entry.mountedVersion = this.currentVersion;
			entry.status.currentVersion = this.currentVersion;
			entry.status.desktop = this.isDesktop;
			if (entry.status.latestVersion !== void 0) entry.status.hasUpdate = compareSemver(entry.status.latestVersion, this.currentVersion) > 0;
			this.reconcileStaleEntry(entry);
		}
		return entry;
	}
	patchEntry(entry, patch, options = {}) {
		const currentVersion = options.preserveVersion === true ? entry.mountedVersion ?? entry.status.currentVersion : this.currentVersion;
		if (options.preserveVersion !== true) entry.mountedVersion = this.currentVersion;
		const nextStatus = {
			...entry.status,
			...patch,
			currentVersion,
			desktop: patch.desktop ?? entry.status.desktop ?? this.isDesktop,
			updatedAt: Date.now()
		};
		if (nextStatus.latestVersion !== void 0 && patch.hasUpdate === void 0) nextStatus.hasUpdate = compareSemver(nextStatus.latestVersion, currentVersion) > 0;
		entry.status = nextStatus;
		return this.snapshotStatus(entry);
	}
	updateStatus(patch) {
		return this.patchEntry(this.slot(), patch);
	}
	async getStatus() {
		const entry = this.slot();
		const source = await inspectInstallSource(this.getProfileDir());
		const pmAvailable = this.getPluginManager() !== void 0;
		const canAutoUpdate = source.canAutoUpdate && pmAvailable;
		const reason = !source.canAutoUpdate ? source.reason : !pmAvailable ? "当前宿主未提供插件管理服务，请使用手动安装更新" : void 0;
		return this.patchEntry(entry, {
			installKind: source.kind,
			canAutoUpdate,
			reason
		});
	}
	async checkForUpdates() {
		const entry = this.slot();
		if (entry.activeRun !== void 0) return this.getStatus();
		const base = await this.getStatus();
		this.updateStatus({
			phase: "checking",
			error: void 0,
			message: "正在检查最新版本…"
		});
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
		}, CHECK_TIMEOUT_MS);
		try {
			const response = await this.fetchImpl(this.releaseApiUrl, {
				headers: {
					accept: "application/vnd.github+json",
					"user-agent": `${PACKAGE_NAME}/${this.currentVersion}`
				},
				signal: controller.signal
			});
			if (!response.ok) throw new Error(`GitHub 返回 HTTP ${String(response.status)}`);
			const release = parseLatestRelease(await response.json(), this.allowLoopback);
			if (release === null) throw new Error("最新 Release 中未找到匹配的 .tgz 安装包");
			entry.latest = release;
			const hasUpdate = compareSemver(release.version, this.currentVersion) > 0;
			return this.updateStatus({
				...base,
				phase: "idle",
				latestVersion: release.version,
				hasUpdate,
				releaseUrl: release.releaseUrl,
				publishedAt: release.publishedAt,
				totalBytes: release.assetSize,
				downloadedBytes: void 0,
				needsRestart: void 0,
				needsRefresh: void 0,
				error: void 0,
				message: hasUpdate ? `发现新版本 v${release.version}` : `已是最新版本 (v${this.currentVersion})`
			});
		} catch (error) {
			const msg = error instanceof Error && error.name === "AbortError" ? "连接 GitHub 超时，请检查网络或代理设置" : `检查更新失败：${error instanceof Error ? error.message : String(error)}`;
			return this.updateStatus({
				...base,
				phase: "error",
				error: msg,
				message: void 0
			});
		} finally {
			clearTimeout(timer);
		}
	}
	cancel() {
		const entry = this.slot();
		if (entry.status.phase === "downloading" && entry.controller !== void 0) {
			entry.controller.abort();
			return this.patchEntry(entry, {
				phase: "idle",
				message: "已取消下载",
				downloadedBytes: void 0,
				error: void 0
			});
		}
		return this.snapshotStatus(entry);
	}
	async startUpdate() {
		const entry = this.slot();
		if (entry.activeRun !== void 0) return this.getStatus();
		let latest = entry.latest;
		if (latest === void 0) {
			const checked = await this.checkForUpdates();
			if (checked.phase === "error") return checked;
			latest = entry.latest;
		}
		if (latest === void 0 || compareSemver(latest.version, this.currentVersion) <= 0) return this.updateStatus({
			phase: "idle",
			hasUpdate: false,
			message: `已是最新版本 (v${this.currentVersion})`,
			error: void 0
		});
		const dir = this.getProfileDir();
		const source = await inspectInstallSource(dir);
		if (!source.canAutoUpdate || source.spec === void 0) return this.updateStatus({
			installKind: source.kind,
			canAutoUpdate: false,
			reason: source.reason,
			phase: "error",
			error: source.reason ?? "当前安装方式不支持自动更新"
		});
		const pm = this.getPluginManager();
		if (pm === void 0) return this.updateStatus({
			canAutoUpdate: false,
			phase: "error",
			error: "当前宿主未提供 pluginManager 服务"
		});
		const hmrEnabled = this.hasHmr();
		const rawPrev = source.spec;
		const previousSpec = rawPrev.startsWith("file:") && !isAbsolute(rawPrev.slice(5)) ? resolve(dir, rawPrev.slice(5)) : rawPrev;
		const release = latest;
		const updatesDir = this.getUpdatesDir();
		this.patchEntry(entry, {
			phase: "downloading",
			downloadedBytes: 0,
			totalBytes: release.assetSize,
			error: void 0,
			needsRestart: void 0,
			needsRefresh: void 0,
			message: `正在下载 v${release.version}…`
		});
		let run;
		run = this.executeUpdate({
			entry,
			release,
			previousSpec,
			pm,
			hmrEnabled,
			dir,
			updatesDir
		}).finally(() => {
			if (entry.activeRun === run) entry.activeRun = void 0;
			entry.controller = void 0;
		});
		entry.activeRun = run;
		return this.snapshotStatus(entry);
	}
	async executeUpdate(params) {
		const { entry, release, previousSpec, pm, hmrEnabled, dir, updatesDir } = params;
		const targetPath = join(updatesDir, release.assetName);
		const partPath = `${targetPath}.part`;
		const controller = new AbortController();
		entry.controller = controller;
		const downloadTimer = setTimeout(() => {
			controller.abort();
		}, DOWNLOAD_TIMEOUT_MS);
		try {
			await mkdir(updatesDir, { recursive: true });
			this.patchEntry(entry, {
				phase: "downloading",
				downloadedBytes: 0,
				totalBytes: release.assetSize,
				error: void 0,
				needsRestart: void 0,
				needsRefresh: void 0,
				message: `正在下载 v${release.version}…`
			}, { preserveVersion: true });
			if (!isAllowedReleaseAssetUrl(release.assetUrl, this.allowLoopback)) throw new Error("安装包地址不在允许的 GitHub Release 域名范围内");
			const response = await this.fetchImpl(release.assetUrl, {
				headers: { "user-agent": `${PACKAGE_NAME}/${this.currentVersion}` },
				redirect: "follow",
				signal: controller.signal
			});
			if (!response.ok || response.body === null) throw new Error(`下载失败（HTTP ${String(response.status)}）`);
			if (response.url && !isAllowedReleaseAssetUrl(response.url, this.allowLoopback)) throw new Error("下载重定向目标不在允许的 GitHub 域名范围内");
			const headerLen = Number(response.headers.get("content-length"));
			const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : release.assetSize;
			if (totalBytes !== void 0 && totalBytes > MAX_TARBALL_BYTES) throw new Error("安装包体积超过安全上限");
			this.patchEntry(entry, { totalBytes }, { preserveVersion: true });
			const hash = createHash("sha256");
			let downloaded = 0;
			let lastReport = 0;
			const sourceStream = Readable.fromWeb(response.body);
			sourceStream.on("data", (chunk) => {
				downloaded += chunk.length;
				if (downloaded > MAX_TARBALL_BYTES) {
					controller.abort();
					sourceStream.destroy(/* @__PURE__ */ new Error("安装包体积超过安全上限"));
					return;
				}
				hash.update(chunk);
				const now = Date.now();
				if (now - lastReport >= 120) {
					lastReport = now;
					this.patchEntry(entry, {
						downloadedBytes: downloaded,
						totalBytes
					}, { preserveVersion: true });
				}
			});
			await pipeline(sourceStream, createWriteStream(partPath));
			this.patchEntry(entry, {
				downloadedBytes: downloaded,
				totalBytes: totalBytes ?? downloaded
			}, { preserveVersion: true });
			if (downloaded === 0 || !await verifyGzipFile(partPath)) throw new Error("下载文件损坏（非有效的 .tgz 压缩包）");
			if (release.assetDigest !== void 0) {
				if (`sha256:${hash.digest("hex")}` !== release.assetDigest) throw new Error("安装包 SHA-256 校验未通过，已终止更新");
			}
			await rename(partPath, targetPath);
		} catch (error) {
			await rm(partPath, { force: true }).catch(() => void 0);
			if (controller.signal.aborted && entry.status.phase === "idle") return;
			const msg = controller.signal.aborted ? "下载超时或已取消，请检查网络后重试" : `下载安装包失败：${error instanceof Error ? error.message : String(error)}`;
			this.patchEntry(entry, {
				phase: "error",
				error: msg,
				message: void 0
			}, { preserveVersion: true });
			return;
		} finally {
			clearTimeout(downloadTimer);
			entry.controller = void 0;
		}
		try {
			if (hmrEnabled) {
				this.patchEntry(entry, {
					phase: "removing",
					message: "正在卸载旧版本…"
				}, { preserveVersion: true });
				const removed = await pm.removeBundle(PACKAGE_NAME);
				if (removed.application === "failed" || removed.application === "cancelled") throw new Error(`卸载旧版本失败：${describeFailure(removed, "未知错误")}`);
			}
			this.patchEntry(entry, {
				phase: "installing",
				message: `正在安装 v${release.version}…`
			}, { preserveVersion: true });
			const installed = await pm.installBundle(targetPath, {
				enabled: true,
				expected: {
					name: PACKAGE_NAME,
					version: release.version
				}
			});
			if (installed.application === "failed" || installed.application === "cancelled") {
				const failReason = describeFailure(installed, "安装失败");
				if (hmrEnabled) {
					this.patchEntry(entry, {
						phase: "restoring",
						message: "新版本安装失败，正在恢复旧版本…"
					}, { preserveVersion: true });
					if (installed.stage === "enable") await pm.removeBundle(PACKAGE_NAME).catch(() => void 0);
					const restored = await pm.installBundle(previousSpec, { enabled: true }).catch((err) => ({
						application: "failed",
						error: { diagnostic: err instanceof Error ? err.message : String(err) }
					}));
					const restoreNote = restored.application === "failed" || restored.application === "cancelled" ? "；旧版本自动恢复失败，请在「插件」页重新安装" : "（已自动恢复旧版本）";
					this.patchEntry(entry, {
						phase: "error",
						error: `安装 v${release.version} 失败：${failReason}${restoreNote}`,
						message: void 0
					}, { preserveVersion: true });
					return;
				}
				this.patchEntry(entry, {
					phase: "error",
					error: `安装 v${release.version} 失败：${failReason}`,
					message: void 0
				}, { preserveVersion: true });
				return;
			}
			await cleanupUnreferencedTarballs(updatesDir, dir, targetPath);
			const needsRestart = installed.application === "restart-required";
			this.logger.info(`self-update completed: ${this.currentVersion} -> ${release.version} (${installed.application ?? "applied"})`);
			this.patchEntry(entry, {
				phase: "done",
				hasUpdate: false,
				latestVersion: release.version,
				needsRestart,
				needsRefresh: !needsRestart,
				error: void 0,
				message: this.doneMessage(release.version, needsRestart)
			}, { preserveVersion: true });
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.logger.warn(`self-update failed: ${msg}`);
			this.patchEntry(entry, {
				phase: "error",
				error: msg,
				message: void 0
			}, { preserveVersion: true });
		}
	}
};
/** Register `/ypuddin/self-update` on DSH's webServer. */
function installSelfUpdate(ctx, deps = {}) {
	const runtimeProfile = ctx.get("profileContext");
	const boundDir = typeof runtimeProfile?.dir === "string" && runtimeProfile.dir.length > 0 ? runtimeProfile.dir : void 0;
	const isDesktop = deps.isDesktop ?? runtimeProfile?.name === "desktop";
	const updater = new SelfUpdater({
		currentVersion: deps.currentVersion ?? PLUGIN_VERSION,
		profileDir: deps.profileDir ?? (boundDir !== void 0 ? () => boundDir : profileDir),
		updatesDir: deps.updatesDir ?? defaultUpdatesDir,
		isDesktop,
		releaseApiUrl: deps.releaseApiUrl,
		allowLoopbackDownloads: deps.allowLoopbackDownloads,
		fetch: deps.fetch,
		getPluginManager: deps.getPluginManager ?? (() => unwrapPluginManager(ctx)),
		hasHmr: deps.hasHmr ?? (() => ctx.get("hmr") !== void 0),
		logger: deps.logger ?? {
			info: (msg) => {
				ctx.logger.info(msg);
			},
			warn: (msg) => {
				ctx.logger.warn(msg);
			}
		}
	});
	return ctx.webServer.register({
		kind: "exact",
		path: SELF_UPDATE_ROUTE_PATH,
		handler: async (req, res) => {
			if (denied(req)) {
				respondJson(res, 403, { error: "仅允许本机或白名单内的客户端访问" });
				return;
			}
			const method = req.method ?? "GET";
			const url = new URL(req.url ?? "/ypuddin/self-update", "http://localhost");
			if (method === "GET") {
				respondJson(res, 200, url.searchParams.get("check") === "1" ? await updater.checkForUpdates() : await updater.getStatus());
				return;
			}
			if (method === "POST") {
				let body = {};
				try {
					const raw = await readBody(req, MAX_MANAGE_BODY_BYTES);
					if (raw.trim().length > 0) body = JSON.parse(raw);
				} catch {
					respondJson(res, 400, { error: "请求体格式错误" });
					return;
				}
				const action = typeof body.action === "string" ? body.action : "";
				if (action === "check") {
					respondJson(res, 200, await updater.checkForUpdates());
					return;
				}
				if (action === "update") {
					const status = await updater.startUpdate();
					respondJson(res, status.phase === "error" ? 409 : 202, status);
					return;
				}
				if (action === "cancel") {
					respondJson(res, 200, updater.cancel());
					return;
				}
				respondJson(res, 400, { error: "未知操作" });
				return;
			}
			respondJson(res, 405, { error: "方法不支持" });
		}
	});
}
//#endregion
//#region src/lite-preset.ts
/**
* 「轻量模式」：DSH 0.4.0 的精简原生工具预设。
* 保留文件、检索、Shell、任务收尾、产物交付、按需 Office 文档处理、时间与提醒、技能、目标、网页、计划、
* 子代理和进度提示；不加入全套交互终端、LSP或需要额外索引后端的历史检索工具。
* 缩短的是默认提示和工具输出预算，不承诺固定的token节省比例。
*
* 宿主不扫描旧预设目录。插件保存可编辑YAML，并通过agentPresets注册；
* 删除文件头的yp-managed标记即交给用户维护，关闭时只清理仍归插件的文件。
*/
/** 预设目录名 = 预设 id(下拉里的内部标识;显示名在 preset.yml)。 */
const LITE_PRESET_ID = "yp-lite";
const AGENT_PRESET_SETTINGS_NS = "agent-preset-registry";
const CORDIS_ORIGINAL = Symbol.for("cordis.original");
function unwrapService(service) {
	if (service === void 0 || service === null) return void 0;
	const original = service[CORDIS_ORIGINAL];
	return typeof original === "object" && original !== null ? original : service;
}
/**
* Check whether this plugin is disabled or removed in the profile manifest / user patch,
* distinguishing an intentional plugin disable/uninstall from a normal DSH process shutdown.
*/
async function isPluginDisabledInProfile(dir = profileDir(), userPatchPath = patchPath()) {
	try {
		const rawPkg = await readFile(join(dir, "package.json"), "utf8");
		const bundles = JSON.parse(rawPkg).dsh?.profile?.bundles;
		if (Array.isArray(bundles) && !bundles.includes("@ypuddin-neko/ypuddin-dsh-tools")) return true;
	} catch {}
	try {
		const rawPatch = await readFile(userPatchPath, "utf8");
		const rows = parse(rawPatch);
		if (Array.isArray(rows)) {
			let disabled;
			for (const row of rows) {
				if (typeof row !== "object" || row === null) continue;
				const rec = row;
				if (rec.id === "ypuddin-dsh-tools" || rec.name === "@ypuddin-neko/ypuddin-dsh-tools") {
					if (typeof rec.disabled === "boolean") disabled = rec.disabled;
				}
			}
			if (disabled === true) return true;
		}
	} catch {}
	return false;
}
/**
* If DSH's saved default preset (`agent-preset-registry.selectedDefault`) currently points
* to `yp-lite`, unset it so subsequent new sessions fall back to DSH's built-in default
* instead of failing with an unknown preset error after this plugin or preset is disabled.
*/
async function resetDefaultPresetIfLite(service, log = () => void 0, hmrCtx, initialDelayMs = 0) {
	if (service === void 0 || typeof service.describe !== "function") return false;
	const delays = initialDelayMs > 0 ? [
		initialDelayMs,
		200,
		600,
		1500
	] : [
		0,
		150,
		500,
		1200
	];
	for (let attempt = 0; attempt < delays.length; attempt += 1) {
		const delay = delays[attempt] ?? 0;
		if (delay > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
		const entry = service.describe().find((item) => item.ns === AGENT_PRESET_SETTINGS_NS);
		const value = entry?.value;
		if ((typeof value === "object" && value !== null ? value.selectedDefault : void 0) !== "yp-lite") return false;
		try {
			if (typeof service.mutate === "function") await afterConfigChange(() => service.mutate(AGENT_PRESET_SETTINGS_NS, [{
				op: "unset",
				path: ["selectedDefault"]
			}], entry?.revision), hmrCtx);
			else if (typeof service.update === "function") await afterConfigChange(() => service.update(AGENT_PRESET_SETTINGS_NS, { selectedDefault: "standard" }, entry?.revision), hmrCtx);
			else return false;
			log("lite-preset: 已将默认预设恢复为 DSH 内置默认值");
			return true;
		} catch (error) {
			if (attempt === delays.length - 1) {
				log(`lite-preset: 恢复默认预设失败: ${error instanceof Error ? error.message : String(error)}`);
				return false;
			}
		}
	}
	return false;
}
/** 所有权标记。内容变了就升版本号,插件据此判断要不要重写。 */
const MANAGED_MARK = "yp-managed: v12";
const isManagedPresetFile = (value) => /^# yp-managed: v\d+\b/.test(value);
const HEADER = `# ${MANAGED_MARK} — 由 @ypuddin-neko/ypuddin-dsh-tools 维护。想手改就删掉这一行,插件从此不再覆盖。\n`;
/** Build a complete DSH 0.4.0 composition; platform selection requires no YAML JS tags. */
const litePresetComposition = (platform = process.platform, bundledSkillDir, hasProfileContext = true) => `${HEADER}# 轻量模式：对齐 DSH 0.4.0 standard 预设工具集，保留较短提示与更紧的上下文/工具输出预算。
# 人工修改前删除第一行yp-managed标记；原始参考为 web-app/presets/standard.patch.yml（DSH 0.4.0）。

- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: >-
      You are a coding agent powered by the {{model}} model. Inspect before editing,
      prefer targeted changes, run relevant checks, and report what changed and
      what you could not verify. For multi-step work, use create_goal before
      starting and update_goal only when the objective is met. If you announce
      a next step, take it in the same response unless approval is needed.

      ${WORKSPACE_GUIDANCE.replaceAll("\n", "\n      ")}

- id: progress-updates
  name: '@deepseek-ai/dsh-progress-updates'

# 工作区里的 AGENTS.md / CLAUDE.md;上限压到 16KB,小模型吃不下 64KB 的项目说明。
- id: agent-instructions
  name: '@deepseek-ai/dsh-agent-instructions'
  config:
    maxBytes: 16384

# 当前时间:按会话注入本地日期时间(默认最多每10分钟一次),提醒工具依赖它换算时间。
- id: time-context
  name: '@deepseek-ai/dsh-time-context'

- id: tool-${platform === "win32" ? "pwsh" : "bash"}
  name: '@deepseek-ai/dsh-tool-${platform === "win32" ? "pwsh" : "bash"}'
  config:
    enableRunInBackground: true
    promoteOnTimeout: true

# 与Shell配套：长命令或前台超时后，模型必须能读输出、列任务和停止自己启动的任务。
- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'

# 提醒:schedule_create/list/view/edit,到点后在原会话里作为后续消息送达。
# 提醒服务与界面在宿主;宿主未提供schedule服务时这四个工具不会注册。
- id: tool-schedule
  name: '@deepseek-ai/dsh-tool-schedule'

# 原生交付卡片：仅声明已经存在的文件，不替模型创建文件。
- id: present
  name: '@deepseek-ai/dsh-tool-present'
  config:
    maxFiles: 4

# 文档渲染/转换/重算（0.3.0 由 tool-office 更名为 tool-document）：按需在加载 Office 技能后才进入工具清单，常态零开销。
- id: tool-document
  name: '@deepseek-ai/dsh-tool-document'

# 运行时 API 只读检查（0.3.0 standard 预设新增）：调试/编写插件时查询宿主与客户端接口。
- id: tool-cordis
  name: '@deepseek-ai/dsh-tool-cordis'

# 插件管理工具（0.3.0 standard 预设新增）：仅在 profile 宿主下启用，每次修改均走审批边界。
- id: tool-plugin-manager
  name: '@deepseek-ai/dsh-plugin-manager/tools'${hasProfileContext ? "" : "\n  disabled: true"}

- id: tool-fs
  name: '@deepseek-ai/dsh-tool-fs'
  config:
    applyPatch: false

- id: tool-fs-search
  name: '@deepseek-ai/dsh-tool-fs-search'
  config:
    sampleOverCapGlobResults: false

# 待办:小模型的外置工作记忆;不开并行进行中,一次只盯一件事。
# (allowParallelInProgress 是必填项,没有默认值——省掉会让整个预设挂载失败)
- id: tool-todo
  name: '@deepseek-ai/dsh-tool-todo'
  config:
    allowParallelInProgress: false

- id: tool-ask-user
  name: '@deepseek-ai/dsh-tool-ask-user'

# 技能:注册表在宿主、按 scope 分层;这两行把本预设接进去——skill-filesystem 发现本地
# 技能根(用户装的技能就在这儿),tool-skill 给模型目录 + 加载器。
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'${bundledSkillDir === void 0 ? "" : `\n  config:\n    customSkillDirs: [${JSON.stringify(bundledSkillDir)}]`}

- id: tool-skill
  name: '@deepseek-ai/dsh-tool-skill'

# 目标:服务和会话驱动在宿主;这里只注册 /goal 命令和 create/update/get_goal 三个工具。
- id: command-goal
  name: '@deepseek-ai/dsh-command-goal'

- id: tool-goal
  name: '@deepseek-ai/dsh-tool-goal'

# 网页:web_search + web_fetch(config 照抄标准预设)。
- id: tool-web
  name: '@deepseek-ai/dsh-tool-web'
  config:
    fetch: true
    searchTimeoutMs: 60000

# 计划模式:exit_plan_mode 工具 + 进入计划模式时注入的规则(文案照抄标准预设)。
- id: planning
  name: cordis:group
  group: true
  isolate:
    planMode: true
  config:
    - id: plan-mode
      name: '@deepseek-ai/dsh-plan-mode'
      config:
        section: |
              You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

              Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

              The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

              Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

              Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.

              When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.

# 子代理遵循宿主的模型选择与深度设置。
- id: tool-subagent-control
  name: '@deepseek-ai/dsh-tool-subagent-control'
  config:
    interrupt: false

- id: tool-subagent
  name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: spawn
    toolName: subagent
    modelSelection: true
    modelDiscovery: true

- id: tool-subagent-fork
  name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: fork
    toolName: subagent_fork

# 压缩阈值与摘要预算独立于模型输出上限。
- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
    toolResultPruner: true
  config:
    - id: compaction-basic
      name: '@deepseek-ai/dsh-compaction-basic'
      config:
        thresholdRatio: 0.7
        headroomTokens: 4096
        maxTokens: 8192
        retainRatio: 0.2
    - id: command-compact
      name: '@deepseek-ai/dsh-command-compact'
    - id: tool-result-pruner
      name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
      config:
        thresholdChars: 4096
        headChars: 2048
        tailChars: 512
`;
const METADATA = `${HEADER}name: 轻量模式
description: 面向第三方 / 本地模型：对齐 DSH 0.4.0 标准工具集（文件、检索、Shell 与后台任务、产物交付、按需文档、时间提醒、技能、目标、网页、计划、子代理、进度提示、运行时检查与插件管理），保留较短提示和更紧的上下文/工具输出预算。
order: 2
`;
/** DSH home(与 dsh-util-home-paths 的默认解析一致:DSH_HOME 或 ~/.dsh)。 */
function dshHome() {
	const env = process.env.DSH_HOME;
	return env !== void 0 && env.length > 0 ? env : join(homedir(), ".dsh");
}
/** 预设目录。 */
function litePresetDir() {
	return join(dshHome(), ".agent-presets", LITE_PRESET_ID);
}
/** 读文件;不存在返回 undefined。 */
async function readOrUndefined(path) {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		throw error;
	}
}
/**
* 一个文件的收敛:缺失或仍带标记且内容不同 → 重写;用户去掉标记 → 一律不碰。
* @returns 'written' | 'kept' | 'user-owned'
*/
async function reconcileFile(path, content) {
	const current = await readOrUndefined(path);
	if (current !== void 0 && !isManagedPresetFile(current)) return "user-owned";
	if (current === content) return "kept";
	await writeFile(path, content, "utf8");
	return "written";
}
/** 装上(开启时落盘并跟版本;关闭时只删仍归插件的文件)。 */
function resolveBundledDshSkills(baseUrls) {
	for (const base of baseUrls) try {
		const dir = join(dirname(createRequire(base).resolve("@deepseek-ai/dsh-agent-preset/package.json")), "skills");
		if (existsSync(dir)) return dir;
	} catch {}
}
async function apply$1(on, log, bundledSkillDir, hasProfileContext = true) {
	const dir = litePresetDir();
	const files = [[join(dir, "agent.cordis.yml"), litePresetComposition(process.platform, bundledSkillDir, hasProfileContext)], [join(dir, "preset.yml"), METADATA]];
	if (on) {
		await mkdir(dir, { recursive: true });
		log("lite-preset: 更新 DSH 0.4.0 轻量组装（对齐 standard 工具集：后台任务、产物交付、按需文档、时间提醒、子代理、进度提示、运行时检查与插件管理）");
		for (const [path, content] of files) {
			const result = await reconcileFile(path, content);
			if (result === "written") log(`lite-preset: 写入 ${path}`);
			else if (result === "user-owned") log(`lite-preset: ${path} 已被用户接管,不覆盖`);
		}
		return;
	}
	let removed = 0;
	for (const [path] of files) {
		const current = await readOrUndefined(path);
		if (current === void 0) continue;
		if (!isManagedPresetFile(current)) {
			log(`lite-preset: ${path} 已被用户接管,保留`);
			continue;
		}
		await rm(path);
		removed += 1;
	}
	if (removed === files.length) {
		await rmdir(dir).catch((error) => {
			if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST" && error.code !== "ENOENT") throw error;
		});
		log("lite-preset: 已移除");
	}
}
/**
* 安装轻量预设管理。
* @param scope - 插件设置作用域(读 `litePresetEnabled`)。
* @param log - 日志出口。
* @returns 卸载器(停止监听并释放预设注册;用户接管的文件保留)。
*/
function installLitePreset(ctx, scope, log) {
	const readCtx = (c, key) => typeof c.get === "function" ? c.get(key) : void 0;
	const boundDir = profileDir();
	const boundPatch = patchPath();
	const entry = process.argv[1];
	const bundledSkillDir = resolveBundledDshSkills([
		import.meta.url,
		join(boundDir, "package.json"),
		...entry && isAbsolute(entry) ? [entry] : []
	]);
	const rawSettings = unwrapService(readCtx(ctx, "settings"));
	const rawHmr = unwrapService(readCtx(ctx, "hmr"));
	const hmrCarrier = rawHmr === void 0 ? void 0 : { get: (key) => key === "hmr" ? rawHmr : void 0 };
	const fiber = ctx.inject(["agentPresets"], (child) => {
		const activeSettings = unwrapService(readCtx(child, "settings")) ?? rawSettings;
		let stopped = false;
		let last;
		let unregister;
		let chain = Promise.resolve();
		const hasProfileContext = readCtx(child, "profileContext") !== void 0 || readCtx(ctx, "profileContext") !== void 0;
		const sync = () => {
			const on = scope.get().litePresetEnabled !== false;
			const defaults = childModelDefaults(scope.get(), hasNativeSubagentModelSelection(child));
			const signature = JSON.stringify([on, defaults]);
			if (signature === last) return;
			last = signature;
			chain = chain.then(async () => {
				if (stopped) return;
				if (unregister !== void 0) {
					await unregister();
					unregister = void 0;
				}
				await apply$1(on, log, bundledSkillDir, hasProfileContext);
				if (!on) {
					await resetDefaultPresetIfLite(activeSettings, log, child);
					return;
				}
				if (stopped) return;
				const dir = litePresetDir();
				const plugins = tunePresetPlugins(parse(await readFile(join(dir, "agent.cordis.yml"), "utf8")), defaults, {}, LITE_PRESET_ID);
				const meta = parse(await readFile(join(dir, "preset.yml"), "utf8"));
				unregister = await child.agentPresets.register({
					...meta,
					id: LITE_PRESET_ID,
					plugins
				});
			}).catch((error) => {
				last = void 0;
				log(`lite-preset: ${String(error)}`);
			});
		};
		child.effect(() => {
			const unwatch = scope.watch(sync);
			sync();
			return async () => {
				stopped = true;
				unwatch();
				await chain;
				await unregister?.();
				if (!isSelfUpdateInProgress(boundDir) && await isPluginDisabledInProfile(boundDir, boundPatch)) resetDefaultPresetIfLite(activeSettings, log, hmrCarrier, 50);
			};
		});
	});
	return () => {
		fiber.dispose();
	};
}
//#endregion
//#region src/turn-times.ts
/** Web route the rail-time client half reads (`GET ?session=<id>`). */
const TURN_TIMES_ROUTE_PATH = "/ypuddin/turn-times";
/** Scan a session's raw events for `turn/start` boundaries → their times. */
async function listTurnTimes(ctx, sessionId) {
	const query = ctx.get("sessionQuery");
	let events;
	try {
		events = (await query?.readSession(sessionId))?.events;
	} catch {}
	if (!Array.isArray(events)) return [];
	const times = [];
	for (const raw of events) {
		if (raw === null || typeof raw !== "object" || raw.type !== "turn/start") continue;
		const turn = raw.data?.turn;
		if (typeof turn !== "number") continue;
		if (times.some((entry) => entry.turn === turn)) continue;
		times.push({
			turn,
			time: typeof raw.time === "number" ? raw.time : null
		});
	}
	return times;
}
/** Handle one turn-times request: feature-gated, same trust fence as the other manage routes. */
async function handleTurnTimes(ctx, req, res, scope) {
	if (scope.get().uiOptimize !== true) {
		respondJson(res, 404, { error: "uiOptimize disabled" });
		return;
	}
	if (denied(req)) {
		respondJson(res, 403, { error: "forbidden" });
		return;
	}
	if (req.method !== "GET") {
		res.writeHead(405, { allow: "GET" });
		res.end();
		return;
	}
	const sessionId = new URL(req.url ?? "", "http://localhost").searchParams.get("session");
	if (sessionId === null || sessionId.length === 0) {
		respondJson(res, 400, { error: "session 缺失" });
		return;
	}
	respondJson(res, 200, { turns: await listTurnTimes(ctx, sessionId) });
}
/**
* Register the turn-times route.
* @param ctx - plugin context carrying webServer.
* @param scope - the toolbox settings scope (feature gate).
* @returns the route registration disposer.
*/
function installTurnTimes(ctx, scope) {
	return ctx.webServer.register({
		kind: "exact",
		path: TURN_TIMES_ROUTE_PATH,
		handler: (req, res) => {
			handleTurnTimes(ctx, req, res, scope);
		}
	});
}
//#endregion
//#region src/memory-tool.ts
const MEMORY_ITEM_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		text: {
			type: "string",
			required: true
		},
		score: { type: "number" }
	}
};
/** Project one action outcome into the model-facing text. */
function renderAction(value) {
	const parts = [];
	if (value.note.length > 0) parts.push(`注意: ${value.note}`);
	if (value.action === "save") parts.push(value.saved.length > 0 ? `已存入长期记忆:\n${value.saved.map((fact) => `- ${fact}`).join("\n")}` : "没有提炼出值得长期保存的内容(内容可能过于临时或宽泛)。");
	else parts.push(value.memories.length > 0 ? `相关记忆(${String(value.memories.length)} 条):\n${value.memories.map((m) => `- ${m.text}${m.score !== void 0 ? `(相关度 ${m.score.toFixed(2)})` : ""}`).join("\n")}` : "没有找到相关记忆。");
	return [{
		type: "text",
		text: parts.join("\n\n")
	}];
}
const DESCRIPTION = "跨会话的长期记忆(用户自托管)。当你了解到「以后每次对话都该记得」的信息时用 save 存入:用户的偏好与习惯、重要决定与约定、项目的长期背景。当你需要回忆用户过往偏好、之前会话的进展或约定时用 search 语义检索;recent 列出已存的记忆清单。不要保存:本会话内显而易见的内容、临时性状态、大段原文(存结论,不存过程)。救援指引:开始一项延续性任务前,先 search 一次相关主题,往往有上次留下的上下文。";
/**
* Register the `memory` tool, gated live on the memory feature + tool switch.
* @param ctx - plugin context (injects `tools`).
* @param scope - toolbox settings scope (gate + mem0 connection source).
* @returns disposer tearing down the injection and any live registration.
*/
function installMemoryTool(ctx, scope) {
	const definition = defineTool({
		name: "memory",
		description: DESCRIPTION,
		parameters: {
			action: {
				type: "string",
				required: true,
				enum: [
					"save",
					"search",
					"recent"
				],
				description: "要执行的动作。"
			},
			content: {
				type: "string",
				description: "action=save 时要记住的内容(写成独立可懂的陈述,含必要上下文)。"
			},
			query: {
				type: "string",
				description: "action=search 时的检索语句(用自然语言描述想回忆什么)。"
			},
			limit: {
				type: "integer",
				description: "action=search/recent 时最多返回几条(默认 search 6 / recent 20)。"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					action: {
						type: "string",
						required: true
					},
					saved: {
						type: "array",
						required: true,
						items: { type: "string" }
					},
					memories: {
						type: "array",
						required: true,
						items: MEMORY_ITEM_SCHEMA
					},
					note: {
						type: "string",
						required: true
					}
				}
			},
			render: (_args, value) => renderAction(value)
		},
		timeoutMs: 12e4,
		async execute(args, _exec) {
			const slice = scope.get();
			if (slice.memoryEnabled !== true || slice.memoryToolEnabled === false) throw new Error("记忆功能未启用(在「记忆设置」开启后重试)。");
			if (slice.mem0Url.length === 0) throw new Error("记忆服务器未配置(在「记忆设置 → 服务器」填入 mem0 地址)。");
			const value = {
				action: String(args.action),
				saved: [],
				memories: [],
				note: ""
			};
			switch (args.action) {
				case "save": {
					const content = (args.content ?? "").trim();
					if (content.length === 0) throw new Error("save 需要 content 参数");
					value.saved = (await mem0Add(slice, content)).map((item) => item.memory);
					break;
				}
				case "search": {
					const query = (args.query ?? "").trim();
					if (query.length === 0) throw new Error("search 需要 query 参数");
					value.memories = (await mem0Search(slice, query, typeof args.limit === "number" && args.limit >= 1 && args.limit <= 20 ? Math.round(args.limit) : 6)).map((item) => ({
						text: item.memory,
						...item.score !== void 0 ? { score: item.score } : {}
					}));
					break;
				}
				case "recent": {
					const limit = typeof args.limit === "number" && args.limit >= 1 && args.limit <= 50 ? Math.round(args.limit) : 20;
					value.memories = (await mem0List(slice)).slice(0, limit).map((item) => ({ text: item.memory }));
					break;
				}
				default: throw new Error(`未知 action: ${String(args.action)}`);
			}
			return value;
		},
		presentCall(args) {
			const detail = args.action === "search" && typeof args.query === "string" ? ` ${args.query.slice(0, 40)}` : "";
			return {
				card: "generic",
				title: `记忆 ${String(args.action)}${detail}`,
				kind: "read"
			};
		}
	});
	const fiber = ctx.inject(["tools"], (toolCtx) => {
		toolCtx.effect(() => {
			let off;
			const sync = () => {
				const s = scope.get();
				const want = s.memoryEnabled === true && s.memoryToolEnabled !== false;
				if (want && off === void 0) off = toolCtx.tools.register(definition);
				else if (!want && off !== void 0) {
					off();
					off = void 0;
				}
			};
			const unwatch = scope.watch(() => {
				sync();
			});
			sync();
			return () => {
				unwatch();
				off?.();
			};
		}, "ypuddin-dsh-tools: memory tool");
	});
	return () => {
		fiber.dispose?.();
	};
}
//#endregion
//#region src/memory-auto.ts
/** Longest query text handed to mem0 (a whole pasted file is not a query). */
const MAX_QUERY_CHARS = 600;
/** Longest text handed to extraction per turn. */
const MAX_CAPTURE_CHARS = 4e3;
/**
* What the person actually typed, and nothing else.
*
* Everything the harness folds into a turn — workspace instructions, the
* runtime-context snapshot, other plugins' contexts — is also user-role text,
* and it dwarfs the real prompt. Selecting on `source.kind === 'user'` keeps
* the query (and the stored memory) to the human's own words; the
* `<system-reminder>` strip is a second fence for reminders inlined into that
* same message.
*/
function textOf(messages) {
	const parts = [];
	for (const message of messages) {
		if (message.source?.kind !== "user") continue;
		for (const block of message.content) {
			if (block.type !== "text" || typeof block.text !== "string") continue;
			const own = block.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
			if (own.length > 0) parts.push(own);
		}
	}
	return parts.join("\n").trim();
}
/** The model-facing recall block. */
function renderRecall(facts) {
	return [
		"以下是关于该用户的长期记忆(来自过往会话,可能与当前话题相关):",
		...facts.map((fact) => `- ${fact}`),
		"若与用户当前所说冲突,以当前对话为准。"
	].join("\n");
}
/**
* Install both automation halves. Mounted via `ctx.inject(['agent'])` so a
* composition without the agent runtime simply never runs them.
* @param ctx - the plugin context.
* @param scope - toolbox settings scope (gates + mem0 connection).
* @returns disposer tearing both halves down.
*/
function installMemoryAuto(ctx, scope) {
	let disposed = false;
	/** Turn keys already captured, so a re-fired turn/end cannot double-store. */
	const capturedTurns = /* @__PURE__ */ new Set();
	/** Latest user text per session, filled at pre-step, consumed at turn/end. */
	const turnText = /* @__PURE__ */ new Map();
	const ready = () => {
		const value = scope.get();
		if (value.memoryEnabled !== true || value.mem0Url.length === 0) return void 0;
		return value;
	};
	const disposers = [];
	{
		const autoCtx = ctx;
		disposers.push(autoCtx.effect(() => autoCtx.on("agent/pre-step", async (payload, next) => {
			const decision = await next();
			const settings = ready();
			if (disposed || settings === void 0) return decision;
			if (payload.step !== 1 || decision.kind !== "enter" || decision.messages.length === 0) return decision;
			const ownText = textOf(decision.messages);
			const query = ownText.slice(0, MAX_QUERY_CHARS);
			if (query.length === 0) return decision;
			const sessionId = String(payload.agent.session.id);
			if (settings.memoryAutoCapture === true) turnText.set(sessionId, ownText.slice(0, MAX_CAPTURE_CHARS));
			if (settings.memoryAutoRecall !== true) return decision;
			let facts = [];
			try {
				facts = (await mem0Search(settings, query, Number.isInteger(settings.memoryRecallLimit) && settings.memoryRecallLimit > 0 ? Math.min(20, settings.memoryRecallLimit) : 6)).map((item) => item.memory);
			} catch (error) {
				autoCtx.logger.warn(`ypuddin-dsh-tools memory recall failed: ${String(error)}`);
				return decision;
			}
			if (disposed || facts.length === 0 || payload.signal.aborted) return decision;
			const recalled = createUserMessage({
				content: [{
					type: "text",
					text: renderRecall(facts)
				}],
				source: {
					kind: "ypuddin-memory",
					form: "recall"
				}
			});
			const lastClaimed = decision.messages.findLastIndex((message) => payload.messages.includes(message));
			return {
				kind: "enter",
				messages: decision.messages.toSpliced(lastClaimed + 1, 0, recalled)
			};
		}), "ypuddin-dsh-tools: memory recall"));
		disposers.push(autoCtx.effect(() => autoCtx.on("session/event", (session, event) => {
			if (event.type !== "turn/end") return;
			const settings = ready();
			if (disposed || settings === void 0 || settings.memoryAutoCapture !== true) return;
			const sessionId = String(session.id);
			const text = turnText.get(sessionId);
			turnText.delete(sessionId);
			if (text === void 0 || text.length === 0) return;
			const key = `${sessionId}:${event.seq ?? text}`;
			if (capturedTurns.has(key)) return;
			capturedTurns.add(key);
			if (capturedTurns.size > 500) capturedTurns.delete(capturedTurns.values().next().value);
			mem0Add(settings, text, { runId: sessionId }).catch((error) => {
				autoCtx.logger.warn(`ypuddin-dsh-tools memory capture failed: ${String(error)}`);
			});
		}), "ypuddin-dsh-tools: memory capture"));
	}
	return () => {
		disposed = true;
		turnText.clear();
		capturedTurns.clear();
		for (const dispose of disposers.reverse()) dispose();
	};
}
//#endregion
//#region src/index.ts
const name = "ypuddin-dsh-tools";
const inject = ["settings", "webServer"];
/**
* Read volatile configuration and mount every feature: the config route, the
* remote-access proxy + shims, the sandbox-escalation fix, legacy vision migration,
* and the three management routes (插件 / MCP / Skills). Each `install*` is
* reconciled live against the settings value.
* @param ctx - plugin context carrying settings and webServer.
* @param config - composition-layer defaults from cordis.yml (schema-resolved).
*/
function apply(ctx, config) {
	const runtimeProfile = ctx.get("profileContext");
	if (runtimeProfile !== void 0) {
		setActiveProfile(runtimeProfile);
		ctx.effect(() => () => {
			setActiveProfile(void 0);
		}, "ypuddin-dsh-tools: profile context");
	}
	ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber));
	validateToolsSettings(plainConfig(config));
	ctx.on("internal/config", function(_raw, next) {
		const raw = next();
		if (this === ctx.fiber) validateToolsSettings(plainConfig(Config(raw)));
		return raw;
	});
	const scope = createSettingsScope(ctx, config);
	ctx.effect(() => installConfigRoute(ctx, scope), "ypuddin-dsh-tools: config route");
	ctx.effect(() => installRemoteAccess(ctx, scope), "ypuddin-dsh-tools: remote access");
	ctx.effect(() => installSandboxEscalationFix(ctx, () => scope.get().sandboxEscalationFix, (callback) => scope.watch(() => {
		callback();
	})), "ypuddin-dsh-tools: sandbox-escalation-fix");
	ctx.effect(() => installVisionRetirement(ctx, scope), "ypuddin-dsh-tools: vision retirement");
	ctx.effect(() => installNativeOptimize(ctx, scope), "ypuddin-dsh-tools: native-optimize");
	ctx.effect(() => installRenderCompareTool(ctx, scope), "ypuddin-dsh-tools: render comparison");
	ctx.effect(() => installWorkspaceGuidance(ctx, scope), "ypuddin-dsh-tools: workspace guidance");
	ctx.effect(() => installModelProbe(ctx, scope), "ypuddin-dsh-tools: model-probe");
	ctx.effect(() => installActivityFeed(ctx, scope), "ypuddin-dsh-tools: activity-feed");
	ctx.effect(() => installEffortLadderRoute(ctx, scope), "ypuddin-dsh-tools: effort-ladder");
	ctx.effect(() => installSubTune(ctx, scope), "ypuddin-dsh-tools: sub-tune");
	ctx.effect(() => installLitePreset(ctx, scope, (line) => {
		ctx.logger.info(line);
	}), "ypuddin-dsh-tools: lite-preset");
	ctx.effect(() => installTurnTimes(ctx, scope), "ypuddin-dsh-tools: turn-times");
	ctx.effect(() => installPlugins(ctx, scope), "ypuddin-dsh-tools: plugins");
	ctx.effect(() => installMcp(ctx, scope), "ypuddin-dsh-tools: mcp");
	ctx.effect(() => installSkills(ctx, scope), "ypuddin-dsh-tools: skills");
	ctx.effect(() => installGit(ctx, scope), "ypuddin-dsh-tools: git");
	const sharedBrowser = new HeadlessBrowser(() => scope.get().browserExecutable);
	ctx.effect(() => () => {
		sharedBrowser.dispose();
	}, "ypuddin-dsh-tools: shared-browser");
	ctx.effect(() => installWorkbench(ctx, scope, sharedBrowser), "ypuddin-dsh-tools: workbench");
	ctx.effect(() => installWebSearchBing(ctx, scope, sharedBrowser), "ypuddin-dsh-tools: web-search-bing");
	ctx.effect(() => installArchiveDelete(ctx, scope), "ypuddin-dsh-tools: archive-delete");
	ctx.effect(() => installTerminal(ctx, scope), "ypuddin-dsh-tools: terminal");
	ctx.effect(() => installPetAssets(ctx, scope), "ypuddin-dsh-tools: pet-assets");
	ctx.effect(() => installThemeAssets(ctx, scope), "ypuddin-dsh-tools: theme-assets");
	ctx.effect(() => installMemory(ctx, scope), "ypuddin-dsh-tools: memory");
	ctx.effect(() => installMemoryTool(ctx, scope), "ypuddin-dsh-tools: memory-tool");
	ctx.effect(() => installMemoryAuto(ctx, scope), "ypuddin-dsh-tools: memory-auto");
	ctx.effect(() => installSelfUpdate(ctx), "ypuddin-dsh-tools: self-update");
}
//#endregion
export { ARCHIVE_DELETE_ROUTE_PATH, CONFIG_ROUTE_PATH, Config, LITE_PRESET_ID, MAX_TIMER_DELAY_MS, MEMORY_ROUTE_PATH, PLUGIN_VERSION, SELF_UPDATE_ROUTE_PATH, SETTINGS_NAMESPACE, SelfUpdater, THEME_ASSET_ROUTE_PATH, TURN_TIMES_ROUTE_PATH, WORKBENCH_ROUTE_PATH, WindowsSandboxAclRepairer, apply, applyFetchTimeout, attachWindowsSandboxConfineRepair, backupDirectoryFor, buildAllowMatcher, classifyConfigRequest, compareSemver, encodeSessionSegment, extractGrantWritePath, inject, injectClientShims, inspectInstallSource, installSelfUpdate, isAllowedReleaseAssetUrl, isLoopbackHostname, isPluginDisabledInProfile, isWindowsAclWorkspaceGrantFailure, isWithinRoot, isWithinWindowsRoot, loopbackTargetFor, name, normalizeEscalationArguments, normalizeRemoteAddress, parseAclDiagnosisSummary, parseAllowlistEntry, parseLatestRelease, parseSemver, projectEscalationParameters, resetDefaultPresetIfLite, resolveRelPath, resolveWindowsPowerShell, sampleOwnHostnames, validThemeRel, validateMemorySettings, validateRemoteAccessSettings, validateToolsSettings, viableTargets };
