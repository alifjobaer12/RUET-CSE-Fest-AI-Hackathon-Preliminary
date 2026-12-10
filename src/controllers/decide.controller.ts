import { Request, Response } from "express";
import { getSession, handleEvent } from "../services/session.service";
import { validateEvent } from "../utils/validator.util";

export const postDecide = async (req: Request, res: Response) => {
  const err = await validateEvent(req.body, getSession);
  if (err) {
    res.status(err.status).json({ error: err.error });
    return;
  }

  const result = await handleEvent(req.body as Record<string, unknown>);
  res.status(result.status).json(result.body);
};
