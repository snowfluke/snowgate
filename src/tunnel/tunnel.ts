// The two ways to give the local server a public https URL. ngrok is the
// default because it needs no domain; Cloudflare needs a domain on Cloudflare.
import type { ChildProcess } from "node:child_process";

export type TunnelChoice = { kind: "ngrok"; domain?: string } | { kind: "cloudflare"; hostname: string };

export type Tunnel = { publicUrl: URL; child: ChildProcess };
