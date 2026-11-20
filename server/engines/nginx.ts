import { gatewayRoutes, routeCatalog } from './routes.js';
import type { StoredService } from '../db.js';
import type { GeneratedGatewayBundle, Project, TailscaleStatus } from '../../shared/types.js';

export function generateNginxGateway(
  project: Project,
  services: StoredService[],
  ts: TailscaleStatus,
): GeneratedGatewayBundle {
  const routes = gatewayRoutes(project, services, ts);
  const locations = routes.map(({ slug, upstream }) => `
    location = /${slug} {
      return 308 /${slug}/$is_args$args;
    }

    location /${slug}/ {
      ${upstream.startsWith('http://host.docker.internal:')
        ? `proxy_pass ${upstream}/;`
        : `set $tailrail_upstream ${upstream};
      rewrite ^/${slug}(/.*)$ $1 break;
      proxy_pass $tailrail_upstream;`}
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_set_header X-TailRail-Engine nginx;
      proxy_set_header X-TailRail-Service "${slug}";
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
    }
`).join('');

  return {
    engine: 'nginx',
    projectId: project.id,
    gatewayPort: project.gatewayPort,
    entryFile: 'nginx.conf',
    files: {
      'routes.json': JSON.stringify(routeCatalog(project, ts, 'nginx', routes), null, 2),
      'nginx.conf': `worker_processes auto;
events {
  worker_connections 1024;
}
http {
  map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      '';
  }
  resolver 127.0.0.11 valid=2s ipv6=off;
  resolver_timeout 3s;
  proxy_connect_timeout 5s;
  proxy_buffering off;
  proxy_request_buffering off;
  proxy_read_timeout 3600s;

  server {
    listen ${project.gatewayPort};
    server_name _;
    absolute_redirect off;

    location = /_health {
      default_type application/json;
      return 200 '{"ok":true,"engine":"nginx"}';
    }

    location = / {
      default_type application/json;
      alias /etc/tailrail/routes.json;
    }

    location = /_tailrail/routes {
      default_type application/json;
      alias /etc/tailrail/routes.json;
    }

${locations}    location / {
      return 404;
    }
  }
}
`,
    },
    routes,
  };
}
