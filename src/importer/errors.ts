export class ImportSafetyError extends Error {
  override readonly name = "ImportSafetyError";
}

export class StateConsistencyError extends Error {
  override readonly name = "StateConsistencyError";
}

export class MasterDataMappingError extends Error {
  override readonly name = "MasterDataMappingError";

  constructor(
    readonly kind: "category" | "stage" | "importance level",
    readonly sourceName: string,
    readonly availableNames: string[],
  ) {
    super(
      `Cannot map source ${kind} ${JSON.stringify(sourceName)}. Available destination values: ${availableNames.join(", ") || "(none)"}`,
    );
  }
}

export class UnsupportedImportCapabilityError extends Error {
  override readonly name = "UnsupportedImportCapabilityError";
}
