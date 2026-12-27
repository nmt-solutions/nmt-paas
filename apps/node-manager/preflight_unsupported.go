//go:build !linux || !amd64

package main

import (
	"fmt"
	"io"

	"github.com/gin-gonic/gin"
)

func checkHost(out io.Writer) bool {
	fmt.Fprintln(out, "Blocked: the native manager requires Linux amd64.")
	return false
}

func installedPreflight() gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}

func bootstrapHandler(string) gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}
