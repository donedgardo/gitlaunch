import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient, Db } from "mongodb";
import {
  A11Y_CREDENTIALS,
  isThrowawayMongoUri,
  seedA11yFixture,
} from "./seedA11yFixture";
import { UserRepository } from "../src/repositories/userRepository";
import { AccountRepository } from "../src/repositories/accountRepository";
import { MembershipRepository } from "../src/repositories/membershipRepository";
import { ServiceRepository } from "../src/repositories/serviceRepository";
import { BuildRepository } from "../src/repositories/buildRepository";
import { PasswordService } from "../src/services/auth/passwordService";
import { ensureAccountForUser } from "../src/services/auth/accountBootstrap";
import { DeploymentStatus } from "../src/services/service/deploymentStatus";

describe("seedA11yFixture", () => {
  let mongoServer: MongoMemoryServer;
  let client: MongoClient;
  let db: Db;
  let databases = 0;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    client = new MongoClient(mongoServer.getUri());
    await client.connect();
  });

  afterAll(async () => {
    await client.close();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    db = client.db(`a11y-${++databases}`);
  });

  it("should seed a verified user who can sign in with the fixture credentials", async () => {
    // Given a fresh database
    // When the fixture is seeded
    const fixture = await seedA11yFixture(db, { saltRounds: 4 });

    // Then the user exists, is verified, and the password checks out
    const user = await new UserRepository(db).findByEmail(
      A11Y_CREDENTIALS.email,
    );
    expect(user?.emailVerified).toBe(true);
    expect(
      await new PasswordService().verify(
        A11Y_CREDENTIALS.password,
        user!.passwordHash!,
      ),
    ).toBe(true);

    // And signing in lands in the seeded account rather than a new one
    const signIn = await ensureAccountForUser({
      userId: user!._id,
      accountName: "unused",
      slugSeed: "unused",
      accountRepository: new AccountRepository(db),
      membershipRepository: new MembershipRepository(db),
    });
    expect(signIn.isNewUser).toBe(false);
    expect(signIn.accountId.equals(fixture.accountId)).toBe(true);
  });

  it("should give the account a configured service with deployed builds to show on the dashboard", async () => {
    // When the fixture is seeded
    const fixture = await seedA11yFixture(db, { saltRounds: 4 });

    // Then the account has the service
    const services = await new ServiceRepository(db).findByAccountId(
      fixture.accountId,
    );
    expect(services.map((s) => s.name)).toEqual([fixture.serviceName]);
    expect(services[0]._id.equals(fixture.serviceId)).toBe(true);
    // ...with its deploy workflow set up, so the board shows builds rather
    // than the setup guide
    expect(services[0].workflowConfigured).toBe(true);

    // And the service has builds, at least one of them live somewhere
    const builds = await new BuildRepository(db).findByAccountAndService(
      fixture.accountId,
      fixture.serviceId,
    );
    expect(builds.length).toBeGreaterThan(1);
    expect(
      builds.some((b) =>
        Object.values(b.deployments).includes(DeploymentStatus.DEPLOYED),
      ),
    ).toBe(true);
  });

  it("should replace an earlier fixture when seeded again", async () => {
    // Given the fixture was already seeded
    await seedA11yFixture(db, { saltRounds: 4 });

    // When it is seeded again
    const fixture = await seedA11yFixture(db, { saltRounds: 4 });

    // Then there is still one user and one service, and sign-in finds them
    expect(
      await db
        .collection("users")
        .countDocuments({ email: A11Y_CREDENTIALS.email }),
    ).toBe(1);
    const services = await new ServiceRepository(db).findByAccountId(
      fixture.accountId,
    );
    expect(services).toHaveLength(1);
  });

  describe("isThrowawayMongoUri", () => {
    it("should accept a database on this machine or the CI service container", () => {
      expect(isThrowawayMongoUri("mongodb://localhost:27017")).toBe(true);
      expect(isThrowawayMongoUri("mongodb://127.0.0.1:27017/gitlaunch")).toBe(
        true,
      );
      expect(isThrowawayMongoUri("mongodb://mongodb:27017")).toBe(true);
    });

    it("should refuse any other host, so a known password never reaches a real database", () => {
      expect(
        isThrowawayMongoUri("mongodb+srv://user:pw@cluster0.example.net/app"),
      ).toBe(false);
      expect(isThrowawayMongoUri("mongodb://db.internal:27017")).toBe(false);
      expect(isThrowawayMongoUri("not a uri")).toBe(false);
    });
  });
});
