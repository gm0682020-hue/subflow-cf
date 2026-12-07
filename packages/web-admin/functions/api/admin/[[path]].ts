import { proxyToBackend, type PagesEventContext } from '../../_proxy.js';

export const onRequest = (context: PagesEventContext) => proxyToBackend(context);
