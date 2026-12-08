// Seeds a signed-in world for the Stark accessibility audit
// (.github/workflows/starkflow.yml): one verified password user, owner of an
// account with a connected GitHub App, a repository, and a service whose
// dashboard has builds in every state worth looking at.
//
// The password is in this file on purpose. The database it lands in is the
// audit job's own service container, created for the run and gone after it, so
// the credentials protect nothing. isThrowawayMongoUri() is what keeps them
// from ever being written somewhere they would.
//
// Run: MONGODB_URI=mongodb://localhost:27017 npx tsx scripts/seedA11yFixture.ts
// Prints key=value lines; in CI they are appended to $GITHUB_OUTPUT.
import { appendFileSync } from "fs";
import { Db, MongoClient, ObjectId } from "mongodb";
import { UserRepository } from "../src/repositories/userRepository";
import { AccountRepository } from "../src/repositories/accountRepository";
import {
  MembershipRepository,
  MembershipRole,
} from "../src/repositories/membershipRepository";
import { RepositoryRepository } from "../src/repositories/repositoryRepository";
import { ServiceRepository } from "../src/repositories/serviceRepository";
import { BuildRepository } from "../src/repositories/buildRepository";
import { PasswordService } from "../src/services/auth/passwordService";
import { DeploymentStatus } from "../src/services/service/deploymentStatus";

export const A11Y_CREDENTIALS = {
  email: "a11y-audit@example.com",
  password: "a11y-audit-throwaway",
} as const;

const ACCOUNT_SLUG = "a11y-audit";
const SERVICE_NAME = "web";

export type A11yFixture = {
  accountId: ObjectId;
  serviceId: ObjectId;
  serviceName: string;
};

const THROWAWAY_HOSTS = new Set(["localhost", "127.0.0.1", "mongodb"]);

// Only a database on this machine, or the CI job's `mongodb` service container.
export function isThrowawayMongoUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    return (
      url.protocol === "mongodb:" &&
      url.hostname !== "" &&
      THROWAWAY_HOSTS.has(url.hostname)
    );
  } catch {
    return false;
  }
}

async function removeEarlierFixture(db: Db): Promise<void> {
  const account = await db
    .collection("accounts")
    .findOne({ slug: ACCOUNT_SLUG });
  if (account) {
    const byAccount = { accountId: account._id };
    for (const name of ["builds", "services", "repositories", "memberships"]) {
      await db.collection(name).deleteMany(byAccount);
    }
    await db.collection("accounts").deleteOne({ _id: account._id });
  }
  await db.collection("users").deleteMany({ email: A11Y_CREDENTIALS.email });
}

export async function seedA11yFixture(
  db: Db,
  options: { saltRounds?: number } = {},
): Promise<A11yFixture> {
  await removeEarlierFixture(db);

  const users = new UserRepository(db);
  const user = await users.createPasswordUser({
    email: A11Y_CREDENTIALS.email,
    passwordHash: await new PasswordService(options.saltRounds).hash(
      A11Y_CREDENTIALS.password,
    ),
    name: "Accessibility Audit",
  });
  await users.markEmailVerified(user._id);

  const accounts = new AccountRepository(db);
  const account = await accounts.create({
    name: "Accessibility Audit",
    slug: ACCOUNT_SLUG,
  });
  await accounts.updateInstallation(account._id, 424242);

  await new MembershipRepository(db).create({
    userId: user._id,
    accountId: account._id,
    role: MembershipRole.Owner,
  });

  const repository = await new RepositoryRepository(db).create({
    accountId: account._id,
    githubRepoId: 424242,
    githubFullName: "a11y-audit/web",
    githubOwner: "a11y-audit",
    githubRepoName: "web",
    isPrivate: false,
    defaultBranch: "main",
  });

  const services = new ServiceRepository(db);
  const service = await services.create({
    accountId: account._id,
    name: SERVICE_NAME,
    repositoryId: repository._id,
    workflowFile: "deploy.yml",
    environments: [
      { name: "staging", order: 0 },
      { name: "prod", order: 1 },
    ],
  });
  await services.markWorkflowConfigured(service._id);

  // Oldest first, so the newest build is the in-flight one at the top of the
  // board. Each row exercises a different status badge.
  const builds = new BuildRepository(db);
  const history: Array<[string, string, Record<string, DeploymentStatus>]> = [
    [
      "a1b2c3d",
      "Initial release",
      { staging: DeploymentStatus.DEPLOYED, prod: DeploymentStatus.DEPLOYED },
    ],
    ["e4f5a6b", "Fix checkout rounding", { staging: DeploymentStatus.ERROR }],
    [
      "c7d8e9f",
      "Add order history page",
      { staging: DeploymentStatus.DEPLOYED },
    ],
    ["0a1b2c3", "Speed up search", { staging: DeploymentStatus.DEPLOYING }],
  ];
  for (const [buildId, message, deployments] of history) {
    await builds.create({
      accountId: account._id,
      serviceId: service._id,
      buildId,
      message,
    });
    for (const [environment, status] of Object.entries(deployments)) {
      await builds.updateDeploymentStatus(
        account._id,
        service._id,
        buildId,
        environment,
        status,
      );
    }
  }

  return {
    accountId: account._id,
    serviceId: service._id,
    serviceName: service.name,
  };
}

async function main(): Promise<void> {
  const uri = process.env.MONGODB_URI ?? "mongodb://localhost:27017";
  if (!isThrowawayMongoUri(uri)) {
    console.error(
      "Refusing to seed: MONGODB_URI is not a local or CI service-container database. " +
        "This fixture writes a user with a published password.",
    );
    process.exit(1);
  }

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const fixture = await seedA11yFixture(client.db("gitlaunch"));
    const lines = [
      `email=${A11Y_CREDENTIALS.email}`,
      `password=${A11Y_CREDENTIALS.password}`,
      `service_id=${fixture.serviceId.toHexString()}`,
      `service_name=${fixture.serviceName}`,
    ].join("\n");
    console.log(lines);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
