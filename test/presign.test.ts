import { describe, expect, it } from "vitest";
import { presign } from "../src/presign";

describe("presign", () => {
  // Example from the AWS S3 docs, "Authenticating Requests: Using Query Parameters".
  it("matches the AWS reference signature", async () => {
    const url = await presign({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "s3",
      expires: 86400,
      date: new Date("2013-05-24T00:00:00Z"),
    });
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt" +
        "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
        "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
        "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host" +
        "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("signs content-length and content-type when given", async () => {
    const url = await presign({
      method: "PUT",
      host: "acct.r2.cloudflarestorage.com",
      path: "/bucket/a.png",
      headers: { "Content-Type": "image/png", "Content-Length": "10" },
      accessKeyId: "a",
      secretAccessKey: "b",
      region: "auto",
      service: "s3",
      expires: 900,
    });
    expect(new URL(url).searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
  });
});
