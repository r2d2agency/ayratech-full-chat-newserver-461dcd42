import jwt from 'jsonwebtoken';
import { setRequestContext } from '../request-context.js';

export const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token não fornecido' });
  }

  // Falha de configuração do servidor não é sessão vencida.
  if (!process.env.JWT_SECRET) {
    return res.status(503).json({ error: 'Servidor iniciando. Tente novamente em instantes.' });
  }

  const token = authHeader.replace('Bearer ', '');

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = decoded.userId;
    req.userEmail = decoded.email;
    req.orgId = decoded.organizationId; // Ensure orgId is available from token

    // enrich structured logs
    setRequestContext({ 
      user_id: decoded.userId, 
      user_email: decoded.email,
      organization_id: decoded.organizationId 
    });

    next();
  } catch (error) {
    return res.status(401).json({ error: 'Token inválido' });
  }
};

