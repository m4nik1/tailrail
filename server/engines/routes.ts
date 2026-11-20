import type { StoredService } from '../db.js';
import type { GeneratedGatewayBundle, Project, TailscaleStatus } from '../../shared/types.js';

export function urlHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

export function dockerResourceName(id: string): string {
  return 'tailrail-' + id.replace('_', '-');
}

export function gatewayRoutes(
  project: Project,
  services: StoredService[],
  ts: TailscaleStatus,
): GeneratedGatewayBundle['routes'] {
  const host = ts.online ? urlHost(ts.selfTailscaleIp) : '127.0.0.1';
  return services
    .filter((service) => service.status === 'running' && service.kind !== 'database'
      && !service.sidecarContainerId && service.kind !== 'gateway' && service.exposureMode === 'gateway' && (service.runtimePort || service.hostPort))
    .map((service) => ({
      serviceId: service.id,
      serviceName: service.name,
      slug: service.slug,
      kind: service.kind,
      upstream: service.runtimePort
        ? `http://${dockerResourceName(service.id)}:${service.runtimePort}`
        : `http://host.docker.internal:${service.hostPort}`,
      publicUrl: `http://${host}:${project.gatewayPort}/${service.slug}/`,
      exposureMode: service.exposureMode,
    }));
}

export function routeCatalog(project: Project, ts: TailscaleStatus, engine: Project['gatewayEngine'], routes: GeneratedGatewayBundle['routes']) {
  return {
    ok: true,
    engine,
    project: project.name,
    tailnet: ts.tailnetDomain,
    routes: routes.map((route) => ({
      service: route.slug,
      name: route.serviceName,
      kind: route.kind,
      url: route.publicUrl,
    })),
  };
}
