import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CreateAppRequestInput } from "@/features/app-requests/types";
import {
  LEGACY_PUBLISH_SKILL_PATH,
  PORTAL_SKILL_PATH,
  buildLegacyPublishToAzureStub,
  buildManagedAppPortalSkill,
} from "./portal-skill";

type FastApiFeatureOptions = {
  hasDatabase: boolean;
  hasEntraLogin: boolean;
};

function toSlug(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "") || "app"
  );
}

export async function buildPythonFastApiGeneratedFiles(
  input: CreateAppRequestInput,
) {
  const options = {
    hasDatabase: input.databaseProvider === "postgresql",
    hasEntraLogin: input.entraLogin,
  };

  return {
    "requirements.txt": await buildRequirements(options),
    ".env.example": buildEnvExample(input, options),
    "main.py": buildMainPy(input, options),
    "README.md": buildReadme(input, options),
    [PORTAL_SKILL_PATH]: buildManagedAppPortalSkill(),
    [LEGACY_PUBLISH_SKILL_PATH]: buildLegacyPublishToAzureStub(),
    "docs/publishing/azure-app-service.md": buildAzureDocs(input, options),
    "docs/publishing/lessons-learned.md": buildLessonsLearned(input, options),
  };
}

async function buildRequirements({
  hasDatabase,
  hasEntraLogin,
}: FastApiFeatureOptions) {
  const baseRequirements = await readFile(
    path.join(process.cwd(), "templates/python-fastapi/files/requirements.txt.template"),
    "utf8",
  );
  return [
    baseRequirements.trimEnd(),
    ...(hasDatabase ? ["psycopg[binary]==3.3.10"] : []),
    ...(hasDatabase || hasEntraLogin ? ["httpx==0.29.0"] : []),
    ...(hasEntraLogin ? ["authlib==1.9.11", "itsdangerous==2.2.0", "cryptography==51.0.1"] : []),
    "",
  ].join("\n");
}

function buildEnvExample(
  input: CreateAppRequestInput,
  { hasDatabase, hasEntraLogin }: FastApiFeatureOptions,
) {
  const lines = [
    ...(hasDatabase
      ? [
          `DATABASE_URL=postgresql://portal:portal@localhost:5432/${toSlug(
            input.appName,
          )}?sslmode=disable`,
        ]
      : []),
    ...(hasEntraLogin
      ? [
          "AUTH_URL=http://localhost:8000",
          "AUTH_SECRET=replace-me",
          "AUTH_MICROSOFT_ENTRA_ID_ID=replace-me",
          "AUTH_MICROSOFT_ENTRA_ID_SECRET=replace-me",
          "AUTH_MICROSOFT_ENTRA_ID_ISSUER=https://login.microsoftonline.com/replace-me/v2.0",
        ]
      : []),
  ];

  if (lines.length === 0) {
    return "# This starter does not require local environment variables by default.\n";
  }

  return `${lines.join("\n")}\n`;
}

function buildMainPy(
  input: CreateAppRequestInput,
  { hasDatabase, hasEntraLogin }: FastApiFeatureOptions,
) {
  const imports = [
    "import os",
    ...(hasDatabase ? ["import psycopg"] : []),
    ...(hasEntraLogin
      ? [
          "import secrets",
          "from authlib.integrations.starlette_client import OAuth",
          "from fastapi import Depends, FastAPI, HTTPException, Request",
          "from fastapi.responses import JSONResponse, RedirectResponse",
          "from starlette.middleware.sessions import SessionMiddleware",
          "from graph_groups import clear_graph_token, save_graph_token",
        ]
      : ["from fastapi import FastAPI"]),
  ];
  const authSetup = hasEntraLogin
    ? `
oauth = OAuth()
oauth.register(
    name="microsoft",
    client_id=os.environ.get("AUTH_MICROSOFT_ENTRA_ID_ID"),
    client_secret=os.environ.get("AUTH_MICROSOFT_ENTRA_ID_SECRET"),
    server_metadata_url=f'{os.environ.get("AUTH_MICROSOFT_ENTRA_ID_ISSUER", "").rstrip("/")}/.well-known/openid-configuration',
    client_kwargs={"scope": "openid email profile User.Read"},
)


def current_user(request: Request):
    user = request.session.get("user")
    if not user:
        raise HTTPException(status_code=401, detail="Sign in required.")
    return user


@app.middleware("http")
async def require_sign_in(request: Request, call_next):
    public_paths = {"/login", "/auth/callback", "/api/health"${hasDatabase ? ', "/api/cu-launch/diagnostics/database"' : ""}}
    if request.url.path in public_paths or request.session.get("user"):
        return await call_next(request)
    if request.url.path.startswith("/api/"):
        return JSONResponse(status_code=401, content={"detail": "Sign in required."})
    return RedirectResponse(url="/login")


# Register sessions last so SessionMiddleware wraps the authorization middleware.
app.add_middleware(
    SessionMiddleware,
    secret_key=os.environ.get("AUTH_SECRET", "replace-me-for-local-dev"),
    https_only=os.environ.get("AUTH_URL", "").startswith("https://"),
)
`
    : "";
  const dataRoute = hasDatabase
    ? `

@app.get("/api/data-status")
def data_status():
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        return {"status": "missing", "message": "DATABASE_URL is not configured."}

    try:
        with psycopg.connect(database_url) as connection:
            with connection.cursor() as cursor:
                cursor.execute("select 1")
                cursor.fetchone()
        return {"status": "ok", "message": "Database connection succeeded."}
    except Exception:
        return {"status": "pending", "message": "Database will be ready after publish."}
`
    : "";
  const authRoutes = hasEntraLogin
    ? `

@app.get("/login")
async def login(request: Request):
    auth_url = os.environ.get("AUTH_URL", "http://localhost:8000").rstrip("/")
    redirect_uri = f"{auth_url}/auth/callback"
    return await oauth.microsoft.authorize_redirect(request, redirect_uri)


@app.get("/auth/callback")
async def auth_callback(request: Request):
    token = await oauth.microsoft.authorize_access_token(request)
    userinfo = token.get("userinfo") or {}
    request.session.clear()
    request.session["user"] = {
        "name": userinfo.get("name"),
        "email": userinfo.get("email") or userinfo.get("preferred_username"),
    }
    request.session["graph_session_id"] = secrets.token_urlsafe(32)
    response = RedirectResponse(url="/protected")
    save_graph_token(request, response, token)
    return response


@app.get("/logout")
def logout(request: Request):
    request.session.clear()
    response = RedirectResponse(url="/")
    clear_graph_token(response)
    return response


@app.get("/protected")
def protected(user=Depends(current_user)):
    return {"message": "Signed in with Cedarville Entra.", "user": user}
`
    : "";

  return `${imports.join("\n")}

app = FastAPI(title=${JSON.stringify(input.appName)})
${hasDatabase ? 'from cu_launch_diagnostics import register_database_diagnostics\nregister_database_diagnostics(app)\n' : ""}
${authSetup}

@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "app": ${JSON.stringify(input.appName)},
    }


@app.get("/")
def root():
    return {
        "name": ${JSON.stringify(input.appName)},
        "description": ${JSON.stringify(input.description)},
        "runtime": "Python 3.14 / FastAPI",
    }
${dataRoute}${authRoutes}`;
}

function buildReadme(
  input: CreateAppRequestInput,
  { hasDatabase, hasEntraLogin }: FastApiFeatureOptions,
) {
  return `# ${input.appName}

${input.description}

This starter is a Python FastAPI app for Azure App Service.

## Local Development

\`\`\`bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn main:app --reload
\`\`\`

## App Data

${
  hasDatabase
    ? "PostgreSQL is enabled through `DATABASE_URL`. Use `/api/data-status` to confirm connectivity after local or Azure configuration."
    : "No database is enabled by default."
}

## Login

${
  hasEntraLogin
    ? "Microsoft Entra browser login is enabled with `/login`, `/auth/callback`, `/logout`, and `/protected` routes. Server-side group checks using delegated `User.Read` are available through `graph_groups.py`; see [group membership guidance](docs/group-memberships.md). Configure a strong random `AUTH_SECRET` of at least 32 characters."
    : "No login is enabled by default."
}

## Publishing

Use \`docs/publishing/azure-app-service.md\` and the generated \`cu-app-portal\` Codex skill for the supported portal-managed Azure App Service path.
`;
}

function buildAzureDocs(
  input: CreateAppRequestInput,
  { hasDatabase, hasEntraLogin }: FastApiFeatureOptions,
) {
  return `# Publish FastAPI To Azure App Service

${input.appName} deploys with Python 3.14 and Gunicorn.

## Runtime

- Runtime stack: \`PYTHON|3.14\`
- Startup command: \`gunicorn -k uvicorn.workers.UvicornWorker main:app\`
- Workflow: \`.github/workflows/deploy-azure-app-service.yml\`

## Feature Settings

- PostgreSQL: ${hasDatabase ? "enabled through `DATABASE_URL`" : "not enabled"}
- Microsoft Entra login: ${
    hasEntraLogin
      ? "enabled through `AUTH_URL`, `AUTH_SECRET`, and Microsoft Entra client settings"
      : "not enabled"
  }

## Verification

After deployment, check \`/api/health\`.${
    hasDatabase ? " Check `/api/data-status` after database settings are applied." : ""
  }${hasEntraLogin ? " Use `/login` to verify the Entra browser flow." : ""}
`;
}

function buildLessonsLearned(
  input: CreateAppRequestInput,
  { hasDatabase, hasEntraLogin }: FastApiFeatureOptions,
) {
  return `# Publishing Lessons Learned

Record manual fixes and deployment blockers here.

## Generated Context

- App: ${input.appName}
- Runtime: Python 3.14 / FastAPI
- PostgreSQL: ${hasDatabase ? "enabled" : "not enabled"}
- Microsoft Entra login: ${hasEntraLogin ? "enabled" : "not enabled"}
`;
}
