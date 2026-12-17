// Integration tests wipe the database they run on, so refuse anything that
// isn't clearly a test database.
export function testDbUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set (see .env.example)");
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(`Refusing to run DB tests on "${dbName}": name must end in _test`);
  }
  return url;
}
