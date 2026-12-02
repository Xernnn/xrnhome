// How the phone signs in to the home server: the sync password, or a device
// login of its own (home-server docs/device-tokens.md, phase 2).
import { authHeaders, failureText } from "../src/utils/homeServer";

jest.mock("expo-secure-store", () => ({}));

const URL = "https://home.test/xrnhome";
// Made up: the shape xrn-device makes, xrndev_<8 hex>_<43 base64url>.
const TOKEN = "xrndev_0a1b2c3d_" + "Ab3_-".repeat(8) + "xyz";

const decoded = (header) => Buffer.from(header.replace(/^Basic /, ""), "base64").toString("utf8");

describe("the login the phone sends", () => {
  it("is the user name and password, as Basic auth", () => {
    const headers = authHeaders({ url: URL, user: "alex", password: "correct horse" });
    expect(headers.Authorization).toMatch(/^Basic /);
    expect(decoded(headers.Authorization)).toBe("alex:correct horse");
  });

  // xrnhome-sync takes `Authorization: Bearer xrndev_…` for a device's own login,
  // which can be revoked without changing the password everywhere. Typed into the
  // password box it went up inside Basic auth, which no server reads as a token,
  // so the phone could only ever sign in with the shared password.
  it("is a device login on its own, as a bearer token", () => {
    expect(TOKEN).toMatch(/^xrndev_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
    const headers = authHeaders({ url: URL, user: "alex", password: TOKEN });
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("takes a token pasted with a space or a line break round it", () => {
    const headers = authHeaders({ url: URL, user: "alex", password: ` ${TOKEN}\n` });
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("stays a password when it only looks a little like a token", () => {
    for (const password of ["xrndev_", "xrndev_0a1b2c3d_short", `${TOKEN}!`, `my ${TOKEN}`]) {
      expect(authHeaders({ url: URL, user: "alex", password }).Authorization).toMatch(/^Basic /);
    }
  });

  it("is left to the browser in the laptop version", () => {
    expect(authHeaders({ url: "/xrnhome", browser: true }).Authorization).toBeUndefined();
  });
});

describe("what the phone says when the server refuses", () => {
  it("names a device login made for other services", () => {
    expect(failureText(403)).toBe("This device's login doesn't reach xrnhome.");
  });
});
