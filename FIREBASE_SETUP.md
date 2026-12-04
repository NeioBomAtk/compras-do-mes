# Ativar compartilhamento familiar

O app continua salvando a lista no celular. O Firebase é usado somente para enviar novos itens e receber atualizações quando houver internet.

## Configurar uma vez

1. No Firebase Console, crie um projeto e registre um aplicativo Web.
2. Ative **Authentication > Sign-in method > Anonymous**.
3. Crie um **Realtime Database**. Copie o objeto de configuração do app Web e preencha `www/js/firebase-config.js` (`apiKey`, `databaseURL`, `projectId` e `appId`). Esses campos identificam o app; não cole uma chave de conta de serviço nesse arquivo.
4. Publique as regras de `firebase.database.rules.json` na seção **Realtime Database > Rules**.
5. Gere e instale uma nova versão do app.

No primeiro celular, toque em **Enviar atualização > Criar grupo** e compartilhe o código exibido apenas com a família. Nos demais celulares, com a mesma configuração Firebase, escolha **Entrar com código**.

As alterações ficam locais até serem enviadas. Quem recebe decide quando aplicar cada lote. A lista existente e as quantidades locais não são substituídas; itens com o mesmo nome são ignorados. Notificações quando o app estiver fechado exigem uma etapa futura de push nativo para Android.
