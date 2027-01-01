import ws from 'k6/ws';
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:4000';
const WS_URL = BASE_URL.replace(/^http/, 'ws');

export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || '15s',
  thresholds: {
    ws_connecting: ['p(95)<500'],
    checks: ['rate>0.95'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/api/auth/test-login`,
    JSON.stringify({ username: 'k6_ws_user', password: 'test-password' }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  const { token } = loginRes.json();
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  const wsRes = http.post(`${BASE_URL}/api/workspace`, JSON.stringify({ title: 'k6-ws-temp' }), { headers });
  const workspaceId = wsRes.json().id;

  const fileRes = http.post(
    `${BASE_URL}/api/workspace/${workspaceId}/files`,
    JSON.stringify({ name: 'load.js', type: 'file', parent_id: null, language: 'javascript' }),
    { headers }
  );
  return { token, workspaceId, fileId: fileRes.json().id };
}

export default function (data) {
  const url = `${WS_URL}/${data.workspaceId}-${data.fileId}?token=${encodeURIComponent(data.token)}`;
  const res = ws.connect(url, {}, (socket) => {
    socket.on('open', () => {
      socket.setTimeout(() => socket.close(), 1000);
    });
  });
  check(res, { 'ws upgraded 101': (r) => r && r.status === 101 });
}

export function teardown(data) {
  if (!data?.workspaceId || !data?.token) return;
  http.del(`${BASE_URL}/api/workspace/${data.workspaceId}`, null, {
    headers: { Authorization: `Bearer ${data.token}` },
  });
}

