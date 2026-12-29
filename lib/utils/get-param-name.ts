export function getParamName(
  target: object,
  propertyKey: string | symbol,
  parameterIndex: number,
): string | undefined {
  const method: unknown = Reflect.get(target, propertyKey);
  if (typeof method !== "function") return undefined;
  const funcStr = Function.prototype.toString.call(method);

  // Extract parameters from function string
  const params =
    funcStr
      .match(/\(([^)]*)\)/)?.[1]
      ?.split(",")
      .map((p: string) => p.trim().split(/[=:]/)[0]?.trim()) || [];

  return params[parameterIndex];
}
