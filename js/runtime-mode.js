import {config} from '../config.js';

export const LOCAL_PLAY_URL = 'club.html?offline=1#open/queue';

export function isLocalhost(hostname){
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

// Vercel builds use connected accounts. Explicit exploration stays browser-local.
export function isLiveMode(params, defaultLive=config.defaultLive===true){
  if(params.has('live'))return params.get('live')!=='0';
  if(params.has('offline')||params.has('explore')||params.has('demo'))return false;
  return defaultLive;
}
