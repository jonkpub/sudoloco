// Serve single byte ranges for native media players when the assets binding
// returns the entire file. Only the packaged movies and voice track use this handler.
export async function videoResponse(request, assets) {
  const response = await assets.fetch(request);
  if (response.status !== 200) return response;
  const headers = new Headers(response.headers);
  headers.set("Accept-Ranges", "bytes");
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") || "");
  if (request.method !== "GET" || !match || (!match[1] && !match[2]))
    return new Response(response.body, { headers });
  const bytes = await response.arrayBuffer(),
    size = bytes.byteLength;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start > end)
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": "bytes */" + size },
    });
  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  headers.set("Content-Length", String(end - start + 1));
  headers.delete("Content-Encoding");
  return new Response(new Uint8Array(bytes, start, end - start + 1), {
    status: 206,
    headers,
  });
}
