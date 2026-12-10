import { Router } from "express";
import { postDecide } from "../controllers/decide.controller";

const router = Router();
router.post("/", postDecide);

export default router;
