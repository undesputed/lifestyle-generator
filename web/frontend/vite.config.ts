import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 3000,
    cors: {
      origin: "http://localhost:8787",
      methods: ['GET', 'POST' , 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    }
   },
  // amazon-cognito-identity-js → buffer expects Node's `global` (undefined in browser)
  define: { global: "globalThis" },
});
