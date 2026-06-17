import dotenv from "dotenv";
dotenv.config();

import "./config/prisma.js"; // 👈 add this line
import {app} from "./app.js";

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});