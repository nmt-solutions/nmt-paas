//go:build !linux || !amd64

package main

import "github.com/gin-gonic/gin"

func installedPreflight() gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}

func bootstrapHandler(string) gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}
