# THE DOOR of an agent's room: a program of ours and no package. `make seed` builds it as manifest-door:local.
FROM node:24-alpine
COPY src/door.mjs src/listening.mjs src/lookover.mjs src/main.mjs src/mirror.mjs src/passing.mjs src/question.mjs src/refusal.mjs /opt/door/
RUN chmod -R a+rX /opt/door
USER node
# Its container has 512 MB: one large question at a time takes about 130, and a flood was seen to reach 233.
CMD ["node", "--max-old-space-size=384", "/opt/door/main.mjs"]
