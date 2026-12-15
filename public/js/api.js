// Every call to the Planager server goes through here, so a desktop shell can
// swap the transport later without touching the views.

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

const qs = (params = {}) => {
  const p = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false);
  return p.length ? `?${new URLSearchParams(p)}` : '';
};

/** Sends a file's bytes as-is. The server reads the name from the query string. */
async function upload(url, file) {
  const res = await fetch(`${url}${qs({ name: file.name })}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

export const api = {
  get: (url, params) => request('GET', url + qs(params)),
  post: (url, body = {}) => request('POST', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  del: (url) => request('DELETE', url),
  upload,
  fileUrl: (id) => `/api/files/${id}`,
};
