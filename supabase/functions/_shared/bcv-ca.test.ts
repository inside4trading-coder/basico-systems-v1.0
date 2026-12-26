import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BCV_INTERMEDIATE_CAS } from "./bcv-ca.ts";

describe("intermedios del BCV", () => {
  const certs = BCV_INTERMEDIATE_CAS.map((pem) => new X509Certificate(pem));

  it("incluye el que firma el certificado actual (OV) y el anterior (DV)", () => {
    expect(certs.map((c) => c.fingerprint256)).toEqual([
      "65:42:D1:76:BE:D5:0F:19:3C:0C:E2:97:AE:44:EC:D8:A0:A8:6B:EC:2E:DE:68:27:69:34:40:59:B4:E7:85:30",
      "8C:54:C3:34:B6:6B:A4:E4:26:77:2A:F4:A3:F9:13:6C:19:A1:AE:C7:29:FD:B2:8C:53:5C:07:A5:A4:EF:22:E0",
    ]);
  });

  it("son autoridades de Sectigo", () => {
    for (const cert of certs) {
      expect(cert.ca).toBe(true);
      expect(cert.issuer).toContain("Sectigo Public Server Authentication Root R46");
    }
  });
});
