import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpException, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { draftSchema, type ChatStreamEvent } from './domain';
import { Triage } from './triage';
import { Agent } from './agent';
import { Accounts } from './accounts';
import { discoverModels } from './model-providers';
import { providerOptions } from './provider-options';

const saveSchema = z.object({ draft: draftSchema, revision: z.number().int().min(0) });
const submitSchema = saveSchema.extend({ sourceUpdated: z.string() });
const chatScope = z.object({
  conversationId: z.uuid(),
  context: z.object({ repo: z.string().max(220), number: z.number().int().positive().optional() }).optional(),
});
const chatSchema = chatScope.extend({ question: z.string().trim().min(1).max(4000), requestId: z.uuid() });
const agentSettingsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('connect'), apiKey: z.string().trim().min(1).max(512).regex(/^[!-~]+$/),
    provider: z.enum(Object.keys(providerOptions) as (keyof typeof providerOptions)[]).optional(),
    baseURL: z.string().trim().max(500).optional(),
  }),
  z.object({ action: z.literal('select'), modelId: z.string().min(1).max(200) }),
  z.object({ action: z.literal('reset') }),
]);

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequestException('提交数据格式无效。');
  return result.data;
}

@Controller()
export class TriageController {
  constructor(private readonly triage: Triage, private readonly agent: Agent, private readonly accounts: Accounts) {}

  private authorize(header?: string) {
    if (header !== 'workbench') throw new ForbiddenException();
  }

  @Get('repos') repos() { return this.triage.repositories(); }
  @Get('issues') issues(@Query('repo') repo: string) { return this.triage.list(repo); }
  @Get('history') history(@Query('repo') repo: string) { return this.triage.history(repo); }
  @Get('chat/sessions')
  chatSessions() { return this.triage.chatSessions(); }

  @Post('settings/agent')
  async updateAgent(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse, @Body() body: unknown, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    const edit = parse(agentSettingsSchema, body);
    const next = await this.accounts.changeAgent(req, res, current => {
      if (edit.action === 'connect') return discoverModels(edit, current, this.agent.defaultModel);
      if (edit.action === 'reset') return undefined;
      const model = current?.models.find(item => item.id === edit.modelId);
      if (!current || !model) throw new BadRequestException('请选择当前 API Key 可用的模型。');
      return { ...current, model };
    });
    return this.triage.repositories(next ?? null);
  }

  @Post('chat')
  chat(@Body() body: unknown, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    return this.triage.chat(parse(chatSchema, body));
  }

  @Post('chat/stream')
  async chatStream(@Body() body: unknown, @Headers('x-triage-client') header: string | undefined, @Res() response: ServerResponse) {
    this.authorize(header);
    const request = parse(chatSchema, body);
    response.statusCode = 200;
    response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    const emit = (event: ChatStreamEvent) => {
      if (!response.destroyed && !response.writableEnded) response.write(JSON.stringify(event) + '\n');
    };
    try {
      const result = await this.triage.chat(request, text => emit({ type: 'delta', text }));
      emit({ type: 'done', ...result });
    } catch (error) {
      emit({ type: 'error', message: error instanceof HttpException ? error.message : '生成回复失败，请重试。' });
    } finally {
      if (!response.destroyed) response.end();
    }
  }

  @Post('chat/history')
  chatHistory(@Body() body: unknown, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    return this.triage.chatHistory(parse(chatScope, body));
  }
  @Get('issues/:number')
  detail(@Query('repo') repo: string, @Param('number', ParseIntPipe) number: number) {
    return this.triage.detail(repo, number);
  }

  @Post('sync')
  sync(@Query('repo') repo: string, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    return this.triage.sync(repo);
  }

  @Post('issues/:number/analyze')
  analyze(@Query('repo') repo: string, @Param('number', ParseIntPipe) number: number, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    return this.triage.analyze(repo, number);
  }

  @Post('issues/:number/draft')
  save(@Query('repo') repo: string, @Param('number', ParseIntPipe) number: number, @Body() body: unknown, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    const { draft, revision } = parse(saveSchema, body);
    return this.triage.save(repo, number, draft, revision);
  }

  @Post('issues/:number/submit')
  submit(@Query('repo') repo: string, @Param('number', ParseIntPipe) number: number, @Body() body: unknown, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    const { draft, revision, sourceUpdated } = parse(submitSchema, body);
    return this.triage.submit(repo, number, draft, revision, sourceUpdated);
  }

  @Post('issues/:number/retry')
  retry(@Query('repo') repo: string, @Param('number', ParseIntPipe) number: number, @Headers('x-triage-client') header?: string) {
    this.authorize(header);
    return this.triage.retry(repo, number);
  }
}
