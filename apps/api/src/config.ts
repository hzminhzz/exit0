import { Config, Context, Effect, Layer, Redacted } from "effect";

export interface AppConfigShape {
  readonly host: string;
  readonly port: number;
  readonly corsOrigin: string;
  readonly publicApiOrigin: string;
  readonly sqlitePath: string;
  readonly dailyCreditCap: number;
  readonly coingeckoApiKey: Redacted.Redacted<string> | undefined;
  readonly solanaMainnetRpcUrl: string;
  readonly jupiterApiBaseUrl: string;
  readonly jupiterApiKey: Redacted.Redacted<string> | undefined;
  readonly sgtDevAllowlist: ReadonlySet<string>;
}

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
  "@exit0/api/AppConfig",
) {
  static readonly layer: Layer.Layer<AppConfig, Config.ConfigError> = Layer.effect(
    AppConfig,
    Effect.gen(function* () {
      const host = yield* Config.String("HOST").pipe(Config.withDefault("0.0.0.0"));
      const port = yield* Config.Number("PORT").pipe(Config.withDefault(8787));
      const corsOrigin = yield* Config.String("CORS_ORIGIN").pipe(Config.withDefault("*"));
      const publicApiOrigin = yield* Config.String("PUBLIC_API_ORIGIN").pipe(
        Config.withDefault("http://127.0.0.1:8787"),
      );
      const sqlitePath = yield* Config.String("SQLITE_PATH").pipe(
        Config.withDefault("./exit0.sqlite"),
      );
      const dailyCreditCap = yield* Config.Number("DAILY_CREDIT_CAP").pipe(
        Config.withDefault(20000),
      );
      const coingeckoApiKey = yield* Config.option(Config.Redacted("COINGECKO_API_KEY"));
      const solanaMainnetRpcUrl = yield* Config.String("SOLANA_MAINNET_RPC_URL").pipe(
        Config.withDefault("https://api.mainnet-beta.solana.com"),
      );
      const jupiterApiBaseUrl = yield* Config.String("JUPITER_API_BASE_URL").pipe(
        Config.withDefault("https://lite-api.jup.ag"),
      );
      const jupiterApiKey = yield* Config.option(Config.Redacted("JUPITER_API_KEY"));
      const rawAllowlist = yield* Config.String("SGT_DEV_ALLOWLIST").pipe(
        Config.withDefault(""),
      );
      const sgtDevAllowlist = new Set(
        rawAllowlist
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );

      return AppConfig.of({
        host,
        port,
        corsOrigin,
        publicApiOrigin,
        sqlitePath,
        dailyCreditCap,
        coingeckoApiKey: coingeckoApiKey._tag === "Some" ? coingeckoApiKey.value : undefined,
        solanaMainnetRpcUrl,
        jupiterApiBaseUrl,
        jupiterApiKey: jupiterApiKey._tag === "Some" ? jupiterApiKey.value : undefined,
        sgtDevAllowlist,
      });
    }),
  );
}
