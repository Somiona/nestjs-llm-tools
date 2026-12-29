import type { INestApplication, ModuleMetadata, Provider, Type } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { LlmToolsModule, LlmToolsService, type LlmToolsModuleOptions } from "../../index";

export interface ToolsTestAppOptions<TContext = any> {
  readonly moduleOptions?: LlmToolsModuleOptions<TContext>;
  readonly imports?: ModuleMetadata["imports"];
  readonly providers?: Provider[];
  readonly controllers?: Type<any>[];
}

export interface ToolsTestApp<TContext = any> {
  readonly app: INestApplication;
  readonly moduleRef: TestingModule;
  readonly service: LlmToolsService<TContext>;
  close(): Promise<void>;
}

/** Boots an isolated NestJS application wired with `LlmToolsModule.forRoot(...)`. */
export async function createToolsTestApp<TContext = any>(
  config: ToolsTestAppOptions<TContext> = {},
): Promise<ToolsTestApp<TContext>> {
  const moduleRef = await Test.createTestingModule({
    imports: [LlmToolsModule.forRoot<TContext>(config.moduleOptions), ...(config.imports ?? [])],
    providers: config.providers ?? [],
    controllers: config.controllers ?? [],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();

  return {
    app,
    moduleRef,
    service: app.get(LlmToolsService),
    close: () => app.close(),
  };
}
