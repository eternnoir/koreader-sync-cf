export const ErrorCode = {
  ACCEPT_HEADER_MISSING: 100,
  ACCEPT_HEADER_INVALID: 101,
  ACCEPT_VERSION_UNSUPPORTED: 102,
  JSON_PARSE_ERROR: 103,
  BODY_NOT_OBJECT: 104,
  INTERNAL_ERROR: 2000,
  UNAUTHORIZED: 2001,
  USER_EXISTS: 2002,
  INVALID_FIELDS: 2003,
  DOCUMENT_MISSING: 2004,
  REGISTRATION_DISABLED: 2005,
  ACCOUNT_NOT_FOUND: 2006,
  DOCUMENT_NOT_SERVABLE: 2007,
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

interface ErrorDefinition {
  readonly status: number;
  readonly message: string;
}

export const ERRORS: Record<ErrorCode, ErrorDefinition> = {
  [ErrorCode.ACCEPT_HEADER_MISSING]: {
    status: 412,
    message: "Accept header not set.",
  },
  [ErrorCode.ACCEPT_HEADER_INVALID]: {
    status: 412,
    message: "Invalid Accept header format.",
  },
  [ErrorCode.ACCEPT_VERSION_UNSUPPORTED]: {
    status: 412,
    message: "Unsupported version specified in the Accept header.",
  },
  [ErrorCode.JSON_PARSE_ERROR]: {
    status: 400,
    message: "Could not parse JSON in body.",
  },
  [ErrorCode.BODY_NOT_OBJECT]: {
    status: 400,
    message: "Body should be a JSON hash.",
  },
  [ErrorCode.INTERNAL_ERROR]: {
    status: 502,
    message: "Unknown server error.",
  },
  [ErrorCode.UNAUTHORIZED]: {
    status: 401,
    message: "Unauthorized",
  },
  [ErrorCode.USER_EXISTS]: {
    status: 402,
    message: "Username is already registered.",
  },
  [ErrorCode.INVALID_FIELDS]: {
    status: 403,
    message: "Invalid request",
  },
  [ErrorCode.DOCUMENT_MISSING]: {
    status: 403,
    message: "Field 'document' not provided.",
  },
  [ErrorCode.REGISTRATION_DISABLED]: {
    status: 402,
    message: "User registration is disabled.",
  },
  [ErrorCode.ACCOUNT_NOT_FOUND]: {
    status: 404,
    message: "Account not found.",
  },
  [ErrorCode.DOCUMENT_NOT_SERVABLE]: {
    status: 403,
    message: "Field 'document' contains characters the read route cannot serve.",
  },
};

export class ApiError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(ERRORS[code].message);
    this.name = "ApiError";
    this.code = code;
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

export function errorResponse(code: ErrorCode): Response {
  const def = ERRORS[code];
  return jsonResponse({ code, message: def.message }, def.status);
}
