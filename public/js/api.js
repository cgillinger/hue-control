// Thin API client. Cookies carry the session, so every call is same-origin with
// credentials. Errors throw with the server's Swedish message and code.

async function req(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Något gick fel (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

export const api = {
  me: () => req('GET', '/auth/me'),
  login: (name, pin) => req('POST', '/auth/login', { name, pin }),
  logout: () => req('POST', '/auth/logout'),

  status: () => req('GET', '/hue/status'),
  rooms: () => req('GET', '/hue/rooms'),
  setRoom: (id, state) => req('PUT', `/hue/rooms/${id}`, state),
  roomLights: (id) => req('GET', `/hue/rooms/${id}/lights`),
  setLight: (id, state) => req('PUT', `/hue/lights/${id}`, state),
};
