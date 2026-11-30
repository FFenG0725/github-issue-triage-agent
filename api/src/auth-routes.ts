import { Body, Controller, ForbiddenException, Get, Headers, Post, Query, Redirect, Req, Res, BadRequestException } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { Accounts } from './accounts';

const tokenSchema = z.object({ token: z.string().trim().min(16).max(512).regex(/^[\w-]+$/) });
const switchSchema = z.object({ id: z.string().min(1).max(100) });
const repoSchema = z.object({ id: z.string().min(1).max(100), repos: z.array(z.string().min(3).max(220)) });

function parse<T>(schema: z.ZodType<T>, body: unknown, client?: string) {
  if (client !== 'workbench') throw new ForbiddenException();
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequestException('账号设置格式无效。');
  return result.data;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly accounts: Accounts) {}

  @Get()
  settings(@Req() req: IncomingMessage) { return this.accounts.settings(req); }

  @Get('github')
  @Redirect()
  start(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse) {
    return { url: this.accounts.startOAuth(req, res) };
  }

  @Get('github/callback')
  @Redirect()
  async callback(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse, @Query('code') code: string, @Query('state') state: string) {
    return { url: await this.accounts.finishOAuth(req, res, code, state) };
  }

  @Post('token')
  async token(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse, @Body() body: unknown, @Headers('x-triage-client') client?: string) {
    const { token } = parse(tokenSchema, body, client);
    await this.accounts.addToken(req, res, token);
    return { ok: true };
  }

  @Post('switch')
  switch(@Req() req: IncomingMessage, @Body() body: unknown, @Headers('x-triage-client') client?: string) {
    this.accounts.switch(req, parse(switchSchema, body, client).id);
    return { ok: true };
  }

  @Post('logout')
  logout(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse, @Headers('x-triage-client') client?: string) {
    if (client !== 'workbench') throw new ForbiddenException();
    this.accounts.logout(req, res);
    return { ok: true };
  }

  @Post('repositories')
  async save(@Req() req: IncomingMessage, @Body() body: unknown, @Headers('x-triage-client') client?: string) {
    const { id, repos } = parse(repoSchema, body, client);
    await this.accounts.saveRepositories(req, id, repos);
    return { ok: true };
  }
}
