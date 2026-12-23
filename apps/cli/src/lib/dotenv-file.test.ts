import { setEnvVar, setEnvVars } from "./dotenv-file";

describe(setEnvVar, () => {
  it.each(["pa$$word", "a$&b", "a$`b", "a$'b", "$1"])(
    "writes %j the same way over an existing key as for a new one",
    (value) => {
      expect(setEnvVar("FIRST=1\nSECRET=old\nLAST=2\n", "SECRET", value)).toBe(
        `FIRST=1\nSECRET=${value}\nLAST=2\n`,
      );
      expect(setEnvVar("FIRST=1\n", "SECRET", value)).toBe(`FIRST=1\nSECRET=${value}\n`);
    },
  );

  it.each([
    ["KEY=1\nOTHER=x\nKEY=2\n", "OTHER=x\nKEY=new\n"],
    ["KEY=1\nOTHER=x\nexport KEY=2\n", "OTHER=x\nKEY=new\n"],
    ["KEY=1\n\n  KEY = 2\nOTHER=x\n", "\nKEY=new\nOTHER=x\n"],
    ["KEY=1\r\nKEY=2\r\nOTHER=x\r\n", "KEY=new\r\nOTHER=x\r\n"],
    ["# KEY=1\nMY_KEY=2\nKEY.B=3\n", "# KEY=1\nMY_KEY=2\nKEY.B=3\nKEY=new\n"],
  ])("leaves one definition of the key, whatever defines it: %j", (content, expected) => {
    expect(setEnvVar(content, "KEY", "new")).toBe(expected);
  });
});

describe(setEnvVars, () => {
  it("lets the later entry win on a repeated key", () => {
    expect(
      setEnvVars("KEY=0\n", [
        ["KEY", "1"],
        ["KEY", "2"],
      ]),
    ).toBe("KEY=2\n");
  });
});
