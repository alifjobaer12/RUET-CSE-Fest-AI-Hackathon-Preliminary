import { NextFunction, Request, Response } from "express";

/** Converts Express JSON SyntaxError into Night Watch 400 MALFORMED_JSON. */
export const jsonErrorMiddleware = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ error: "MALFORMED_JSON" });
    return;
  }
  next(err);
};
