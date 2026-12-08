ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine
WORKDIR /usr/src/app
COPY . .
RUN npm ci
# The ECS task definition targets container port 80. Stay root so bind succeeds
# without a task-level sysctl for unprivileged ports.
EXPOSE 80
CMD ["node", "index.js", "80"]
