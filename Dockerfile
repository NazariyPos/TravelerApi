# syntax=docker/dockerfile:1.7
# =============================================================================
# TravelerAPI — .NET 10 multi-stage Dockerfile
# =============================================================================

# ---------- Stage 1: build ----------
FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine AS build

WORKDIR /src

COPY TravelerApi/TravelerApi.csproj TravelerApi/
RUN dotnet restore TravelerApi/TravelerApi.csproj

COPY TravelerApi/ TravelerApi/

WORKDIR /src/TravelerApi

RUN dotnet publish TravelerApi.csproj \
    -c Release \
    -o /app/publish \
    /p:UseAppHost=false

# ---------- Stage 2: runtime ----------
FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine AS runtime

RUN apk add --no-cache curl tzdata

WORKDIR /app

COPY --from=build /app/publish .

USER app

ENV ASPNETCORE_URLS=http://+:8080 \
    ASPNETCORE_ENVIRONMENT=Production \
    DOTNET_RUNNING_IN_CONTAINER=true

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=40s \
  CMD curl --fail --silent --show-error http://localhost:8080/health || exit 1

ENTRYPOINT ["dotnet", "TravelerApi.dll"]