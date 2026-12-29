import { HttpError } from '../../core/http-error';

/** Credentials stay on the server; renew once when Fleetx rejects a token. */
export function createFleetxClient(send: typeof fetch = fetch) {
  let token = process.env.FLEETX_ACCESS_TOKEN?.trim() || '';
  let loginRequest: Promise<void> | undefined;
  let fuelRetryAt = 0;
  let nextFuelRequestAt = 0;

  async function paceFuelRequest() {
    const wait = Math.max(0, nextFuelRequestAt - Date.now());
    if (wait) await new Promise<void>(resolve => setTimeout(resolve, wait));
    nextFuelRequestAt = Date.now() + 1000;
  }

  async function login() {
    const username = process.env.FLEETX_USERNAME;
    const password = process.env.FLEETX_PASSWORD;
    if (!username || !password) throw new HttpError(503, 'Fleetx credentials are not configured.');
    const body = new FormData();
    body.set('username', username);
    body.set('password', password);
    body.set('grant_type', 'password');
    const response = await send('https://api.fleetx.io/api/v1/login', {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new HttpError(502, 'Fleetx authentication failed.');
    const data = await response.json() as { access_token?: unknown } | null;
    if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
      throw new HttpError(502, 'Fleetx authentication returned an invalid response.');
    }
    token = data.access_token;
  }

  function renew() {
    loginRequest ??= login().finally(() => { loginRequest = undefined; });
    return loginRequest;
  }

  return {
    cooldownUntil(): number { return fuelRetryAt; },
    async reverseAddresses(coordinates: {id:string;latitude:number;longitude:number}[]): Promise<unknown> {
      if(!token)await renew();
      const request=()=>send('https://api.fleetx.io/api/v1/geocode/reverse/bulk',{
        method:'POST',headers:{Authorization:`Bearer ${token}`,Accept:'application/json','Content-Type':'application/json'},
        body:JSON.stringify({lang:'en',coordinates}),redirect:'error',signal:AbortSignal.timeout(30000),
      });
      const sentToken=token;
      let response=await request();
      if(response.status===401){if(token===sentToken)await renew();response=await request();}
      if(!response.ok)throw new HttpError(502,'Refueling locations are unavailable.');
      return response.json();
    },
    async get(path: string, params: Record<string, string | number | boolean> = {}): Promise<unknown> {
      if (Date.now() < fuelRetryAt) throw new HttpError(503, 'Fleetx fuel refresh is cooling down after a rate limit. Saved reports remain available.');
      const allowed = new Set([
        '/api/v1/fuel_entries/search', '/api/v2/vehicles/search', '/api/v1/tp/vehicles/raw-data',
        '/api/v1/alarms/', '/api/v1/analytics/account/vehicle/', '/api/v1/analytics/day-wise-aggregation',
        '/api/v1/overview/utilization/daily', '/api/v1/overview/vehicle-utilization',
        '/api/v1/trips/byNumber',
      ]);
      if (!allowed.has(path)) throw new HttpError(400, 'Unsupported Fleetx fuel data source.');
      try {
        if (!token) await renew();
        const url = new URL(path, 'https://api.fleetx.io');
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
        const request = () => send(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(30000),
        });
        const sentToken = token;
        await paceFuelRequest();
        let response = await request();
        if (response.status === 401) {
          if (token === sentToken) await renew();
          await paceFuelRequest();
          response = await request();
        }
        if (response.status === 429) {
          const retry = response.headers.get('retry-after');
          const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : retry ? (Date.parse(retry) - Date.now()) / 1000 : 300;
          fuelRetryAt = Date.now() + Math.max(60, Math.min(3600, Number.isFinite(seconds) ? seconds : 300)) * 1000;
          throw new HttpError(503, 'Fleetx fuel request limit reached. Saved reports remain available while refresh waits.');
        }
        if (!response.ok) throw new HttpError(502, `Fleetx fuel data is unavailable (HTTP ${response.status}).`);
        return await response.json();
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(502, 'Fleetx fuel request failed or timed out.');
      }
    },
    async live(): Promise<unknown> {
      try {
        if (!token) await renew();
        const request = () => send('https://api.fleetx.io/api/v1/analytics/live', {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        const sentToken = token;
        let response = await request();
        if (response.status === 401) {
          if (token === sentToken) await renew();
          response = await request();
        }
        if (!response.ok) throw new HttpError(502, 'Fleetx live data is unavailable.');
        return await response.json();
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (error instanceof Error && error.name === 'TimeoutError') {
          throw new HttpError(504, 'Fleetx request timed out.');
        }
        throw new HttpError(502, 'Fleetx live request failed.');
      }
    },
  };
}
