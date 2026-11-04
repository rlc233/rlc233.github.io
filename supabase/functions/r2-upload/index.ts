// Edge Function: r2-upload
// Solo la administradora. Devuelve URLs firmadas (15 min) para subir fotos y vídeos a R2.
// Cada elemento lleva siempre una imagen (.jpg). Si es un vídeo, también una clave para el vídeo.
import { createClient } from "npm:@supabase/supabase-js@2";
import { AwsClient } from "https://esm.sh/aws4fetch@1.0.20";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXT = /^[a-z0-9]{2,5}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: isAdmin } = await supa.rpc("is_admin");
    if (!isAdmin) return json({ error: "No autorizado" }, 403);

    const body = await req.json();
    const { gallery_id } = body;
    // "items" (nuevo): [{}, {video_ext:"mov"}, ...]. "count" (antiguo): solo fotos.
    const items: { video_ext?: string }[] = Array.isArray(body.items)
      ? body.items
      : Array.from({ length: Number(body.count) || 0 }, () => ({}));
    if (!UUID.test(gallery_id) || items.length < 1 || items.length > 500) return json({ error: "Datos no válidos" }, 400);
    for (const it of items) {
      const e = it?.video_ext;
      if (e !== undefined && !(typeof e === "string" && EXT.test(e.toLowerCase()))) return json({ error: "Extensión no válida" }, 400);
    }

    const account = Deno.env.get("R2_ACCOUNT_ID");
    const bucket = Deno.env.get("R2_BUCKET");
    const keyId = Deno.env.get("R2_ACCESS_KEY_ID");
    const secret = Deno.env.get("R2_SECRET_ACCESS_KEY");
    if (!account || !bucket || !keyId || !secret) return json({ error: "R2 no está configurado todavía" }, 503);

    const aws = new AwsClient({ accessKeyId: keyId, secretAccessKey: secret, service: "s3", region: "auto" });
    const presign = async (key: string) => {
      const url = new URL(`https://${account}.r2.cloudflarestorage.com/${bucket}/${key}`);
      url.searchParams.set("X-Amz-Expires", "3600");
      const signed = await aws.sign(new Request(url, { method: "PUT" }), { aws: { signQuery: true } });
      return signed.url;
    };

    const uploads: { key: string; url: string; video_key?: string; video_url?: string }[] = [];
    for (const it of items) {
      const key = `${gallery_id}/${crypto.randomUUID()}.jpg`;
      const entry: { key: string; url: string; video_key?: string; video_url?: string } = { key, url: await presign(key) };
      if (it?.video_ext) {
        const vkey = `${gallery_id}/${crypto.randomUUID()}.${it.video_ext.toLowerCase()}`;
        entry.video_key = vkey;
        entry.video_url = await presign(vkey);
      }
      uploads.push(entry);
    }
    return json({ uploads });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
