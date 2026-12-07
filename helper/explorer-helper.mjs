// Starts the Explorer helper on http://127.0.0.1:5680 (this PC only). See helper/lib.mjs for what it does and why.
//   node helper/explorer-helper.mjs        (or scripts\Start-ExplorerHelper.ps1)
// Reads the PUBLIC Supabase url and anon key from frontend\.env.local (the same values the app and n8n use). It holds no secret:
// the secret key stays in scripts\supabase.key, which only the upload scripts read.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp, createJobManager, createSupabaseChecks, readEnvFile } from './lib.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.EXPLORER_HELPER_PORT || 5680);
const env = readEnvFile(join(repo, 'frontend', '.env.local'));
const url = process.env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
if (!url || !anonKey) { console.error('frontend\\.env.local needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.'); process.exit(2); }
if (!/^https:\/\//.test(url)) { console.error('The Supabase url must start with https://'); process.exit(2); }

const server = createApp({ repo, port, supabase: createSupabaseChecks({ url, anonKey }), jobs: createJobManager({ repo }) });
server.listen(port, '127.0.0.1', () => console.log(`Explorer helper ready on http://127.0.0.1:${port} (this PC only). Stop with Ctrl+C.`));
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use (is the helper already running?).` : e.message); process.exit(1); });
