import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Accounts } from './accounts';
import { AuthController } from './auth-routes';
import { Agent } from './agent';
import { GitHub } from './github';
import { TriageController } from './routes';
import { Triage } from './triage';
import { Vectors } from './vectors';
import { identity } from './identity';

@Module({ controllers: [TriageController, AuthController], providers: [GitHub, Agent, Triage, Vectors, Accounts] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const accounts = app.get(Accounts);
  app.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    accounts.run(req, () => {
      const active = identity.getStore();
      const login = typeof active === 'object' ? active.login : active === 'legacy' ? app.get(Triage).legacyAccount()?.login : '';
      const expected = req.headers['x-triage-account'];
      if (expected && !req.url?.startsWith('/auth') && expected !== login) {
        res.statusCode = 409;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ message: '当前账号已切换，请刷新页面。' }));
        return;
      }
      next();
    });
  });
  app.enableShutdownHooks();
  await app.listen(4018, '127.0.0.1');
}
void bootstrap();
