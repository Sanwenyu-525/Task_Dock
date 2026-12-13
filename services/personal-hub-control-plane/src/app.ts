/** 依赖组装与应用工厂（便于集成测试用 app.inject，无需真实网络/数据库）。 */
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { ControlPlaneConfig } from './config.js';
import type { Stores } from './store/interfaces.js';
import { createServices, type ControlPlaneServices } from './services.js';
import { registerHttpRoutes } from './routes/http.js';
import { handleSignalingSocket } from './routes/websocket.js';
import { toApiError } from './routes/errors.js';

/** 保留路由使用的字段名。生产入口与测试共用同一套服务装配。 */
export interface AppDeps extends Omit<ControlPlaneServices, 'pairing' | 'turnIssuer'> {
  pairings: ControlPlaneServices['pairing'];
  turn: ControlPlaneServices['turnIssuer'];
}

export function createDeps(config: ControlPlaneConfig, stores: Stores): AppDeps {
  const { pairing, turnIssuer, ...services } = createServices(config, stores);
  return { ...services, pairings: pairing, turn: turnIssuer };
}

export function createApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 + 4096 });
  app.setErrorHandler((error, _request, reply) => {
    const apiError = toApiError(error);
    reply.code(apiError.statusCode).send({
      ok: false,
      error: { code: apiError.code, message: apiError.message },
    });
  });
  app.register(websocket);
  registerHttpRoutes(app, deps);
  // 在 WebSocket 插件就绪后注册路由，使升级钩子先安装。
  app.register(async (scope) => {
    scope.get('/v1/signaling', { websocket: true }, (socket) => {
      handleSignalingSocket(socket, deps);
    });
  });
  return app;
}
