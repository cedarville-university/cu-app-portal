import type { provisionDatabaseLogin } from "@/features/publishing/azure/postgres";

export const fakeDatabaseLogin: typeof provisionDatabaseLogin = async (target, vault, authorize) => {
  await authorize?.();
  await vault.setSecret({
    name: "CU-LAUNCH-DATABASE-URL",
    value: `postgresql://cu_app_example:fixture@${target.server}.postgres.database.azure.com:5432/${target.database}?sslmode=require`,
  });
  return "isolated";
};
