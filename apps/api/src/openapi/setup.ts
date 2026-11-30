import { type INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { BRAND } from "@find/config";

export const DOCS_PATH = "api/docs";

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle(`${BRAND.name} public API`)
    .setDescription(
      [
        "Read-only public catalogue API (package 01).",
        "",
        "- Money is integer minor units as decimal strings + ISO 4217 currency.",
        "- Timestamps are ISO-8601 UTC; `timezone` fields are IANA names for display.",
        "- Only published data is returned. Errors use a stable `{ error: { code, message } }` envelope.",
      ].join("\n"),
    )
    .setVersion("1.0.0")
    .build();
  return SwaggerModule.createDocument(app, config);
}

export function setupOpenApi(app: INestApplication): void {
  const document = buildOpenApiDocument(app);
  SwaggerModule.setup(DOCS_PATH, app, document, {
    jsonDocumentUrl: `${DOCS_PATH}/openapi.json`,
    customSiteTitle: `${BRAND.name} API`,
  });
}
