import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:4000';

export const options = {
  stages: [
    { duration: '10s', target: Number(__ENV.VUS || 10) },
    { duration: '20s', target: Number(__ENV.VUS || 10) },
    { duration: '5s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300'],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/auth/test-login`,
    JSON.stringify({ username: 'k6_load_user', password: 'test-password' }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  check(res, { 'setup login 200': (r) => r.status === 200 });
  const body = res.json();
  const wsRes = http.post(
    `${BASE_URL}/api/workspace`,
    JSON.stringify({ title: 'k6-load-temp' }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${body.token}`,
      },
    }
  );
  check(wsRes, { 'setup workspace 200': (r) => r.status === 200 });
  return { token: body.token, workspaceId: wsRes.json().id };
}

export default function (data) {
  const headers = { Authorization: `Bearer ${data.token}` };

  const metricsRes = http.get(`${BASE_URL}/api/metrics`);
  check(metricsRes, { 'metrics 200': (r) => r.status === 200 });

  const wsRes = http.get(`${BASE_URL}/api/workspace/${data.workspaceId}`, { headers });
  check(wsRes, { 'get workspace 200': (r) => r.status === 200 });

  const filesRes = http.get(`${BASE_URL}/api/workspace/${data.workspaceId}/files`, { headers });
  check(filesRes, { 'list files 200': (r) => r.status === 200 });

  sleep(0.2);
}

export function teardown(data) {
  if (!data?.workspaceId || !data?.token) return;
  http.del(`${BASE_URL}/api/workspace/${data.workspaceId}`, null, {
    headers: { Authorization: `Bearer ${data.token}` },
  });
}

