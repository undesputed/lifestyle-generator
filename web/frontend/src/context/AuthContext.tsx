import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from "react";
import { CognitoUserPool, CognitoUser, AuthenticationDetails } from "amazon-cognito-identity-js";

const poolData = {
  UserPoolId: import.meta.env.VITE_COGNITO_USER_POOL_ID,
  ClientId: import.meta.env.VITE_COGNITO_CLIENT_ID,
};

const userPool = new CognitoUserPool(poolData);

interface AuthUser {
  email: string;
  name: string;
  role: "admin" | "user";
}

interface AuthContextType {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<{ newPasswordRequired?: boolean }>;
  completeNewPassword: (newPassword: string) => Promise<void>;
  logout: () => void;
  getAccessToken: () => Promise<string>;
}

const AuthContext = createContext<AuthContextType>(null!);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [cognitoUser, setCognitoUser] = useState<CognitoUser | null>(null);

  function extractUser(session: any): AuthUser {
    const payload = session.getIdToken().decodePayload();
    return {
      email: payload.email || payload["cognito:username"] || "",
      name: payload.name || "",
      role: (payload["cognito:groups"] || []).includes("admin") ? "admin" : "user",
    };
  }

  const doLogout = useCallback(() => {
    const cu = userPool.getCurrentUser();
    cu?.signOut();
    setUser(null);
    setCognitoUser(null);
  }, []);

  useEffect(() => {
    const currentUser = userPool.getCurrentUser();
    if (!currentUser) { setLoading(false); return; }

    currentUser.getSession((err: any, session: any) => {
      if (err || !session?.isValid()) { setLoading(false); return; }
      setUser(extractUser(session));
      setCognitoUser(currentUser);
      setLoading(false);
    });
  }, []);

  async function login(email: string, password: string): Promise<{ newPasswordRequired?: boolean }> {
    const cu = new CognitoUser({ Username: email, Pool: userPool });
    const authDetails = new AuthenticationDetails({ Username: email, Password: password });

    return new Promise((resolve, reject) => {
      cu.authenticateUser(authDetails, {
        onSuccess: (session) => {
          setUser(extractUser(session));
          setCognitoUser(cu);
          resolve({});
        },
        onFailure: reject,
        newPasswordRequired: () => {
          setCognitoUser(cu);
          resolve({ newPasswordRequired: true });
        },
      });
    });
  }

  async function completeNewPassword(newPassword: string): Promise<void> {
    if (!cognitoUser) throw new Error("No pending auth");
    return new Promise((resolve, reject) => {
      cognitoUser.completeNewPasswordChallenge(newPassword, {}, {
        onSuccess: (session) => {
          setUser(extractUser(session));
          resolve();
        },
        onFailure: reject,
      });
    });
  }

  function logout() {
    doLogout();
  }

  // getSession() automatically refreshes the access token using the refresh token
  // when it has expired. If the refresh token itself is expired, it calls the
  // error callback — we treat that as a forced logout so the user is sent to login.
  async function getAccessToken(): Promise<string> {
    const cu = userPool.getCurrentUser();
    if (!cu) throw new Error("Not authenticated");
    return new Promise((resolve, reject) => {
      cu.getSession((err: any, session: any) => {
        if (err) {
          // Refresh token expired or revoked — clear session and force re-login
          doLogout();
          reject(new Error("Session expired. Please log in again."));
          return;
        }
        if (!session?.isValid()) {
          doLogout();
          reject(new Error("Session invalid. Please log in again."));
          return;
        }
        resolve(session.getIdToken().getJwtToken());
      });
    });
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, completeNewPassword, logout, getAccessToken }}>
      {children}
    </AuthContext.Provider>
  );
}
